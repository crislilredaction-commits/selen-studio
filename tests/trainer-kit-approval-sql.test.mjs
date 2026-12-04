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
test("PostgreSQL : accord atomique avant échéance, protection anti-doublon et aucune suppression bloquée", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.daily_sessions (id uuid primary key, organisation_id uuid not null, status text not null, updated_at timestamptz not null);
    create table public.daily_session_dossiers (
      session_id uuid primary key references public.daily_sessions(id) on delete cascade, organisation_id uuid not null
    );
  `);
  await db.exec(await migration("20261204133000_daily_trainer_kit_drafts.sql"));
  await db.exec(await migration("20261204150000_daily_trainer_kit_approval.sql"));
  await db.query("insert into public.daily_sessions values ($1,$2,'draft',$3)",[id,org,revisionTime]);
  await db.query("insert into public.daily_session_dossiers values ($1,$2)",[id,org]);
  assert.equal((await db.query("select public.freeze_daily_trainer_kit($1,$2,0,$3,'QUJD') as ok",[id,org,archive])).rows[0].ok,true);
  const agree = async (version=1, future=false) => (await db.query(
    "select public.approve_daily_trainer_kit($1,$2,$3,$4,$5,$6,$7, now() + case when $8 then interval '1 minute' else interval '-1 minute' end, now() + interval '30 minutes',$9) as ok",
    [id,org,version,key,archive,draft,actor,future,revisionTime])).rows[0].ok;
  const claim = async () => (await db.query("select public.reserve_daily_trainer_kit($1,$2,$3,$4) as token",[id,org,key,revisionTime])).rows[0].token;
  await db.exec("set role authenticated");
  await assert.rejects(() => agree(),/permission denied/i);
  await assert.rejects(claim,/permission denied/i);
  await db.exec("reset role; set role service_role");
  assert.equal(await agree(0),false);
  assert.equal(await agree(1,true),true);
  assert.equal(await claim(),null);
  await db.exec("reset role; update public.daily_trainer_kit_approvals set earliest_at=now()-interval '1 minute'; set role service_role;");
  assert.equal(await agree(1,true),true,"un accord identique ne reprogramme pas la fenêtre");
  const token=await claim();
  assert.match(token,/^[0-9a-f-]{36}$/);
  assert.equal(await claim(),null);
  assert.equal((await db.query("select public.finish_daily_trainer_kit($1,$2,'uncertain') as ok",[id,token])).rows[0].ok,true);
  assert.equal(await claim(),null);
  await db.exec("reset role");
  await db.query("delete from public.daily_sessions where id=$1",[id]);
  assert.equal((await db.query("select count(*)::int as n from public.daily_trainer_kit_approvals")).rows[0].n,0);
  assert.equal((await db.query("select state from public.daily_trainer_kit_send_attempts")).rows[0].state,"uncertain");
});
