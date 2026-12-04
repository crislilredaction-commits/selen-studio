import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL("../supabase/migrations/20261204133000_daily_trainer_kit_drafts.sql", import.meta.url), "utf8");
const id = "01724ba3-fcad-47a2-9972-f3b4b1f37f13";
const old = "01724ba3-fcad-47a2-9972-f3b4b1f37f99";
const org = "01724ba3-fcad-47a2-9972-f3b4b1f37f14";
const outside = "01724ba3-fcad-47a2-9972-f3b4b1f37f15";

test("PostgreSQL : dossier ⇒ préparation privée, clé unique, CAS, permissions et suppression", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  // Fixture minimale du lien et du mécanisme existants en Lot 2C.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.daily_sessions (id uuid primary key, organisation_id uuid not null, status text not null);
    create table public.daily_session_dossiers (
      session_id uuid primary key references public.daily_sessions(id) on delete cascade,
      organisation_id uuid not null
    );
    create function public.fixture_seed_dossier() returns trigger language plpgsql as $$
    begin
      insert into public.daily_session_dossiers values (new.id,new.organisation_id) on conflict do nothing;
      return new;
    end; $$;
    create trigger daily_sessions_seed_dossier after insert on public.daily_sessions
      for each row execute function public.fixture_seed_dossier();
  `);
  const seed = (sessionId) => db.query("insert into public.daily_sessions values ($1,$2,'draft')",[sessionId,org]);
  await seed(old);
  await db.exec(migration);
  await seed(id);
  const rows = async () => (await db.query("select * from public.daily_trainer_kit_drafts")).rows;
  assert.equal((await rows()).length,1,"pas de reprise historique");
  assert.equal((await rows())[0].session_id,id);
  await db.query("insert into public.daily_session_dossiers values ($1,$2) on conflict do nothing",[id,org]);
  assert.equal((await rows()).length,1);
  const freeze = async (organization, revision, fingerprint, data) =>
    (await db.query("select public.freeze_daily_trainer_kit($1,$2,$3,$4,$5) as accepted",
      [id,organization,revision,fingerprint.repeat(64),data])).rows[0].accepted;
  await db.exec("set role authenticated");
  await assert.rejects(rows,/permission denied/i);
  await assert.rejects(() => freeze(org,0,"a","QUJD"),/permission denied/i);
  await db.exec("reset role; set role service_role");
  assert.equal(await freeze(outside,0,"a","QUJD"),false);
  assert.equal(await freeze(org,0,"a","QUJD"),true);
  assert.equal(await freeze(org,0,"a","QUJD"),true,"retry de la même version");
  assert.equal(await freeze(org,0,"b","REVG"),false,"écriture concurrente devenue obsolète");
  assert.equal(await freeze(org,1,"b","REVG"),true);
  assert.equal(Number((await rows())[0].revision),2);
  assert.equal((await rows())[0].archive_base64,"REVG");
  await db.exec("reset role");
  await db.query("update public.daily_sessions set status='archived' where id=$1",[id]);
  assert.equal(await freeze(org,2,"c","R0hJ"),false);
  await db.query("delete from public.daily_sessions where id=$1",[id]);
  assert.deepEqual(await rows(),[]);
});
