import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = (name) => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const id = (n) => `01724ba3-fcad-47a2-9972-${String(n).padStart(12, "0")}`;
const org = id(101);
const outside = id(102);

test("PostgreSQL : activation privée, baux bornés, réessais et exclusion des dossiers hors périmètre", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.daily_sessions (id uuid primary key, organisation_id uuid not null, status text not null, end_date date);
    create table public.daily_session_dossiers (
      session_id uuid primary key references public.daily_sessions(id) on delete cascade,
      organisation_id uuid not null
    );
  `);
  await db.exec(await migration("20261204143147_daily_trainer_kit_drafts.sql"));
  await db.exec(await migration("20261204143159_daily_trainer_kit_worker.sql"));
  const seed = async (n, orgId, status = "draft", until = null) => {
    await db.query("insert into public.daily_sessions values ($1,$2,$3,$4)",[id(n),orgId,status,until]);
    await db.query("insert into public.daily_session_dossiers values ($1,$2)",[id(n),orgId]);
  };
  for (const n of [1,2,3,4,5]) await seed(n,org);
  await seed(6,outside);
  await seed(7,org,"archived");
  await seed(8,org,"ready","2000-01-01");
  const claim = async (scope) => (await db.query("select * from public.claim_daily_trainer_kit_jobs($1)",[scope])).rows;
  await db.exec("set role authenticated");
  await assert.rejects(() => claim([org]),/permission denied/i);
  await db.exec("reset role; set role service_role");
  assert.deepEqual(await claim([]),[]);
  assert.deepEqual((await claim([org])).map(x=>x.session_id).sort(),[1,2,3].map(id));
  assert.deepEqual((await claim([org])).map(x=>x.session_id).sort(),[4,5].map(id));
  assert.deepEqual(await claim([org]),[],"un worker concurrent ne reprend aucun bail valide");
  await db.exec("reset role");
  await db.query("update public.daily_trainer_kit_drafts set attempts = 3, next_attempt_at = now() - interval '1 minute' where session_id = $1",[id(1)]);
  assert.deepEqual((await claim([org])).map(x=>x.session_id),[id(1)]);
  const retry = (await db.query("select attempts, next_attempt_at > now() + interval '23 hours' as daily_retry from public.daily_trainer_kit_drafts where session_id = $1",[id(1)])).rows[0];
  assert.deepEqual(retry,{attempts:4,daily_retry:true});
  await db.query("select public.freeze_daily_trainer_kit($1,$2,0,$3,'QUJD')",[id(1),org,"a".repeat(64)]);
  await db.query("update public.daily_trainer_kit_drafts set next_attempt_at = now() - interval '1 minute' where session_id = $1",[id(1)]);
  assert.deepEqual(await claim([org]),[],"un ZIP déjà préparé ne déclenche pas de second rendu");
});
