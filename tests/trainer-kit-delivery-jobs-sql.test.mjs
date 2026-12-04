import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const id = "01724ba3-fcad-47a2-9972-f3b4b1f37f13";
const org = "01724ba3-fcad-47a2-9972-f3b4b1f37f14";
const actor = "01724ba3-fcad-47a2-9972-f3b4b1f37f15";
const key = "a".repeat(64), archive = "b".repeat(64), draft = "c".repeat(64);
const revisionTime = "2030-01-01T10:00:00Z";
test("PostgreSQL : sélection livraison ciblée, org silencieuse et clôture de la file", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.organisations (id uuid primary key,status text,client_notifications_paused boolean);
    create table public.daily_sessions (id uuid primary key, organisation_id uuid not null, status text not null, updated_at timestamptz not null);
    create table public.daily_session_dossiers (
      session_id uuid primary key references public.daily_sessions(id) on delete cascade, organisation_id uuid not null
    );
  `);
  await db.exec(await migration("20261204143147_daily_trainer_kit_drafts.sql"));
  await db.exec(await migration("20261204143200_daily_trainer_kit_approval.sql"));
  await db.exec(await migration("20261204153800_daily_trainer_kit_dispatch_jobs_additive.sql"));
  await db.query("insert into public.organisations values ($1,'active',true)",[org]);
  await db.query("insert into public.daily_sessions values ($1,$2,'draft',$3)",[id,org,revisionTime]);
  await db.query("insert into public.daily_session_dossiers values ($1,$2)",[id,org]);
  assert.equal((await db.query("select public.freeze_daily_trainer_kit($1,$2,0,$3,'QUJD') as ok",[id,org,archive])).rows[0].ok,true);
  const agree = async (version=1, future=false) => (await db.query(
    "select public.approve_daily_trainer_kit($1,$2,$3,$4,$5,$6,$7, now() + case when $8 then interval '1 minute' else interval '-1 minute' end, now() + interval '30 minutes',$9) as ok",
    [id,org,version,key,archive,draft,actor,future,revisionTime])).rows[0].ok;
  const claim = async () => (await db.query("select public.reserve_daily_trainer_kit($1,$2,$3,$4) as token",[id,org,key,revisionTime])).rows[0].token;
  const due = async (orgs) => (await db.query("select * from public.list_due_daily_trainer_kit_deliveries($1)",[orgs])).rows;
  assert.equal(await agree(),true);
  assert.deepEqual(await due([org]),[]);
  await db.query("update public.organisations set client_notifications_paused=false where id=$1",[org]);
  assert.deepEqual(await due([]),[]);
  assert.deepEqual(await due([org]),[{session_id:id,organisation_id:org}]);
  assert.deepEqual(await due([org]),[],"bail de contrôle en cours");
  const token=await claim();
  assert.ok(token);
  await db.query("select public.finish_daily_trainer_kit($1,$2,'uncertain')",[id,token]);
  assert.deepEqual((await db.query("select state,provider_id from public.daily_trainer_kit_send_attempts")).rows,[{state:"uncertain",provider_id:null}]);
  assert.equal((await db.query("select has_function_privilege('service_role','public.finish_daily_trainer_kit(uuid,uuid,text)','execute') as ok")).rows[0].ok,true);
  assert.equal((await db.query("select has_function_privilege('service_role','public.finish_daily_trainer_kit_with_receipt(uuid,uuid,text,text)','execute') as ok")).rows[0].ok,true);
  await db.query("update public.daily_trainer_kit_approvals set next_check_at=now()-interval '1 minute'");
  assert.deepEqual(await due([org]),[],"un résultat incertain ne part plus");
});
