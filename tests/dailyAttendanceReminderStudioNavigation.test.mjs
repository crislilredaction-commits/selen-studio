import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { isolatedTsModule } from "./helpers/isolatedTsModule.mjs";
const dossier=await readFile(new URL("../src/app/agent/daily/session-dossiers/[id]/page.tsx",import.meta.url),"utf8");
const id="12345678-1000-4000-8000-000000000001", rev="12345678-1000-4000-8000-000000000002";
const jsx=(type,props)=>({type,...props});
function setup({enabled="true",owner=true,scope=["scope-a"]}={}){
  const read=[];
  const page=isolatedTsModule("src/app/agent/daily/session-dossiers/[id]/relances/page.tsx",{
    "react/jsx-runtime":{jsx,jsxs:jsx}, "next/link":{default:"Link"},
    "@/app/agent/api/support/_utils":{requireLilOwner:async()=>({ok:owner,email:"owner@example.invalid"})},
    "@/lib/server/dailyOrganisationScope":{getDailyOrganisationIdsForAgent:async()=>scope},
    "@/lib/server/supabaseAdmin":{createSupabaseAdminClient:()=>({from(table){
      read.push(table);
      const q={select(columns){assert.doesNotMatch(columns,/token|digest|to_email/);return q;},
        eq(k,v){if(k==="organisation_id")assert.equal(v,"scope-a");if(k==="session_id")assert.equal(v,id);return q;},
        in(k,v){assert.deepEqual([k,v],["organisation_id",scope]);return q;},gt(){return q;},order(){return q;},
        maybeSingle:async()=>({data:{id,organisation_id:"scope-a"},error:null}),
        limit:async()=>({data:[{id:rev,recipient_role:"trainer",subject:"Rappel fictif"}],error:null})};
      return q;
    }})},
  },{process:{env:{SELEN_ATTENDANCE_STUDIO_REVIEW_ENABLED:enabled,
      SELEN_ATTENDANCE_REVIEW_SIGNING_KEY:"test-only-credential-fixture-no-production"}}}).default;
  return {page,read};
}
test("entrée de dossier protégée et liste limitée aux aperçus de la session",async()=>{
  assert.match(dossier,/isOwnerLil\(auth\.email\) && process\.env\.SELEN_ATTENDANCE_STUDIO_REVIEW_ENABLED/);
  const a=setup(),ctx={params:Promise.resolve({id})};
  const page=JSON.stringify(await a.page(ctx));
  assert.ok(page.includes(`/relances/accord?revision=${rev}`));
  assert.match(page,/Rappel fictif/);
  assert.deepEqual(a.read,["daily_sessions","daily_attendance_reminder_review_previews"]);
  for(const flags of [{enabled:"false"},{owner:false},{scope:[]}]){
    const b=setup(flags);await b.page(ctx);assert.deepEqual(b.read,[]);
  }
});
