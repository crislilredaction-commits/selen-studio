import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const id=(n)=>`01724ba3-fcad-47a2-9972-${String(n).padStart(12,"0")}`;
const [session,org,trA,trB,trC,userA,userB,userC,actor]=Array.from({length:9},(_,i)=>id(i+1));
const archive="a".repeat(64), stamp="2026-12-01T10:00:00Z";
const entry=(trainer_id,user_id,char,key)=>({trainer_id,user_id,email_hash:char.repeat(64),approval_key:key.repeat(64)});
const A=entry(trA,userA,"b","e"), B=entry(trB,userB,"c","f"), C=entry(trC,userC,"d","1");

test("migration complète PostgreSQL : sélection indépendante, collision, mode silencieux, révision, suppression",async(t)=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.organisations (id uuid primary key,status text,client_notifications_paused boolean);
    create table public.daily_sessions (id uuid primary key,organisation_id uuid not null,status text not null, updated_at timestamptz not null);
    create table public.daily_session_dossiers (session_id uuid primary key references public.daily_sessions(id) on delete cascade,organisation_id uuid not null);
  `);
  for(const name of ["20261204143147_daily_trainer_kit_drafts.sql","20261204143200_daily_trainer_kit_approval.sql",
    "20261204153800_daily_trainer_kit_dispatch_jobs_additive.sql","20261204153805_daily_trainer_kit_recipient_delivery_additive.sql"])
    await db.exec(await migration(name));
  await db.query("insert into public.organisations values ($1,'active',false)",[org]);
  await db.query("insert into public.daily_sessions values ($1,$2,'draft',$3)",[session,org,stamp]);
  await db.query("insert into public.daily_session_dossiers values ($1,$2)",[session,org]);
  await db.query("select public.freeze_daily_trainer_kit($1,$2,0,$3,'QUJD')",[session,org,archive]);
  const approve=async(entries,cutoff="30 minutes",rev=1)=>(await db.query(
    "select public.approve_daily_trainer_kit_recipients($1,$2,$3,$4,$5,now()-interval '5 minutes',now()+$6::interval,$7,$8) as ok",
    [session,org,rev,archive,actor,cutoff,stamp,JSON.stringify(entries)])).rows[0].ok;
  const reserve=async(r)=>(await db.query("select public.reserve_daily_trainer_kit_recipient($1,$2,$3,$4,$5,$6) as token",
    [session,org,r.trainer_id,r.approval_key,stamp,archive])).rows[0].token;
  const due=async(scope)=> (await db.query("select * from public.list_due_daily_trainer_kit_recipient_jobs($1)",[scope])).rows;
  const finish=async(token,state)=>db.query("select public.finish_daily_trainer_kit_recipient($1,$2,$3)",[session,token,state]);
  await db.exec("set role authenticated");
  await assert.rejects(()=>approve([A]),/permission denied/i);
  await assert.rejects(()=>due([org]),/permission denied/i);
  await db.exec("reset role; set role service_role");
  assert.equal((await db.query("select has_function_privilege('service_role','public.reserve_daily_trainer_kit(uuid,uuid,text,timestamptz)','execute') as ok")).rows[0].ok,true);
  assert.equal(await approve([A,B],"30 minutes",0),false);
  assert.equal(await approve([A,B],"-1 minute"),false);
  assert.equal(await approve([A,B]),true);
  assert.deepEqual(await due([]),[]);
  assert.deepEqual((await due([org])).map(r=>r.trainer_id).sort(),[trA,trB].sort());
  assert.deepEqual(await due([org]),[]);
  await db.exec("reset role");
  await db.query("insert into public.daily_trainer_kit_send_attempts(session_id,approval_key,state) values ($1,$2,'uncertain')",[session,A.approval_key]);
  assert.equal(await reserve(B),null,"un ancien envoi incertain ne peut pas être transmis à nouveau");
  await db.query("delete from public.daily_trainer_kit_send_attempts where session_id=$1",[session]);
  await db.exec("set role service_role");
  const a=await reserve(A);
  assert.ok(a);
  await finish(a,"uncertain");
  assert.equal(await reserve(A),null);
  const b=await reserve(B);
  assert.ok(b);
  await finish(b,"accepted");
  // Changing an address, profile or user must not create another attempt for a known identity.
  const rotated=entry(trA,userA,"9","2");
  const alternate=entry(trC,userB,"8","3");
  assert.equal(await approve([rotated,alternate]),true);
  assert.equal(await approve([rotated,alternate]),true);
  const versions=(await db.query("select approval_key,active,deactivated_at is not null as inactive_mark from public.daily_trainer_kit_recipient_approvals")).rows;
  assert.equal(versions.length,4,"ancien accord conservé, et réessai sans doublon");
  assert.ok(versions.some(r=>r.approval_key===A.approval_key && !r.active && r.inactive_mark));
  assert.ok(versions.some(r=>r.approval_key===rotated.approval_key && r.active && !r.inactive_mark));
  assert.equal(await reserve(A),null,"l'ancien accord n'autorise plus aucun envoi");
  assert.equal(await reserve(rotated),null);
  assert.equal(await reserve(alternate),null);
  assert.equal(await approve([C]),true);
  await db.exec("reset role");
  await db.query("update public.organisations set client_notifications_paused=true where id=$1",[org]);
  assert.deepEqual(await due([org]),[]);
  assert.equal(await reserve(C),null);
  await db.query("update public.organisations set client_notifications_paused=false where id=$1",[org]);
  assert.ok(await reserve(C));
  await db.query("delete from public.daily_sessions where id=$1",[session]);
  assert.equal((await db.query("select count(*)::int as n from public.daily_trainer_kit_recipient_approvals")).rows[0].n,0);
  assert.equal((await db.query("select count(*)::int as n from public.daily_trainer_kit_recipient_attempts")).rows[0].n,3);
});
