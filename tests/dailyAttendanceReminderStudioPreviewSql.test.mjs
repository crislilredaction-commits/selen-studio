import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("the Studio preview read model is server-only, immutable and bounded",async()=>{
  const db=new PGlite();
  try{
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
    await db.exec(await readFile(new URL("../supabase/migrations/20261216184500_daily_attendance_reminder_review_previews.sql",import.meta.url),"utf8"));
    const ids=[1,2,3,4].map(n=>`12345678-1000-4000-8000-00000000000${n}`);
    const args=[...ids,"a".repeat(64),"Aperçu [lien masqué]"];
    const insert=()=>db.query(`insert into public.daily_attendance_reminder_review_previews(
      organisation_id,session_id,slot_id,recipient_id,recipient_role,digest,from_email,to_email,subject,display_text)
      values ($1,$2,$3,$4,'trainer',$5,'hello@selen-editions.fr','sandbox@example.invalid','Rappel fictif',$6) returning id`,args);
    for(const role of ["anon","authenticated"]){
      await db.exec("set role "+role);
      await assert.rejects(insert(),{code:"42501"});
      await assert.rejects(db.exec("select public.prune_expired_daily_attendance_reminder_previews()"),{code:"42501"});
      await assert.rejects(db.exec("select * from public.daily_attendance_reminder_review_previews"),{code:"42501"});
    }
    await db.exec("set role service_role");
    assert.equal((await insert()).rows.length,1);
    await assert.rejects(insert(),{code:"23505"});
    args[5]="https://www.selen-editions.fr/daily/portail/apprenant/fixture";
    await assert.rejects(insert(),{code:"23514"});
    await assert.rejects(db.exec("update public.daily_attendance_reminder_review_previews set subject='Modifié'"),{code:"42501"});
    assert.equal((await db.query("select public.prune_expired_daily_attendance_reminder_previews() as purged")).rows[0].purged,0);
    await db.exec("reset role; update public.daily_attendance_reminder_review_previews set created_at=now()-interval '31 minutes', expires_at=now()-interval '1 minute'; set role service_role;");
    assert.equal((await db.query("select public.prune_expired_daily_attendance_reminder_previews() as purged")).rows[0].purged,1);
  }finally{await db.close();}
});
