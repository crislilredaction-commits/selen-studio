import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isolatedTsModule } from "./helpers/isolatedTsModule.mjs";
const path = "src/app/agent/daily/session-dossiers/[id]/relances/accord/route.ts";
const [owner,session,revision,org,slot,recipient,other]=[1,2,3,4,5,6,7].map(n=>`12345678-1000-4000-8000-00000000000${n}`);
const origin="https://studio.example.invalid";
const URLStr=`${origin}/agent/daily/session-dossiers/${session}/relances/accord?revision=${revision}`;
const ctx={params:Promise.resolve({id:session})};
const request=(text, options={})=>new Request(URLStr,{
  ...(text!==undefined ? {method:"POST",body:text,headers:{origin:options.origin??origin,"content-type":"application/x-www-form-urlencoded"}} : {}),
});
function setup(changes={}) {
  const snapshot={id:revision,session_id:session,organisation_id:org,slot_id:slot,recipient_role:"trainer",recipient_id:recipient,
    digest:"a".repeat(64),from_email:"hello@selen-editions.fr",to_email:"formation@example.invalid",subject:"Rappel fictif",
    display_text:"Bonjour, <b>aperçu</b>. [Lien personnel masqué]",expires_at:new Date(Date.now()+300000).toISOString(),...changes.snapshot};
  const calls={reads:0,records:[]};
  const db={from(table){
    assert.equal(table,"daily_attendance_reminder_review_previews"); calls.reads++;
    let allowed=true;
    const q={select(){return q},eq(k,v){allowed&&=snapshot[k]===v;return q},in(k,ids){allowed&&=ids.includes(snapshot[k]);return q},
      async maybeSingle(){return {data:allowed?snapshot:null,error:null}}};
    return q;
  },async rpc(name,payload){calls.records.push({name,payload});return {data:true,error:null};}};
  const route=isolatedTsModule(path,{
    "node:crypto":{createHmac,timingSafeEqual},
    "@/app/agent/api/support/_utils":{requireLilOwner:async()=>changes.auth??{ok:true,userId:owner,email:"owner@example.invalid"}},
    "@/lib/server/dailyOrganisationScope":{getDailyOrganisationIdsForAgent:async()=>changes.scope??[org]},
    "@/lib/server/supabaseAdmin":{createSupabaseAdminClient:()=>db},
  },{Buffer,TextDecoder,process:{env:{SELEN_ATTENDANCE_STUDIO_REVIEW_ENABLED:changes.enabled??"true",
    SELEN_ATTENDANCE_REVIEW_SIGNING_KEY:"test-only-credential-fixture-no-production"}}});
  return {route,calls,snapshot};
}
async function preview(f) {
  const r=await f.route.GET(request(),ctx);
  assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"private, no-store, max-age=0");
  const html=await r.text();
  assert.match(html,/formation@example\.invalid/);assert.match(html,/&lt;b&gt;aperçu&lt;\/b&gt;/);
  assert.doesNotMatch(html,/a{64}|http/);
  return html.match(/name="approval" value="([a-f0-9]{64})"/)[1];
}
test("Studio renders a private preview and records only the exact owner agreement",async()=>{
  const f=setup();const proof=await preview(f);
  const post=await f.route.POST(request("approval="+proof),ctx);
  assert.equal(post.status,200);assert.match(await post.text(),/Aucun e-mail envoyé/);
  assert.equal(f.calls.records.length,1);
  const call=f.calls.records[0];assert.equal(call.name,"record_daily_attendance_reminder_approval");
  assert.equal(JSON.stringify(call.payload),JSON.stringify({p_org:org,p_session:session,p_slot:slot,p_role:"trainer",p_recipient:recipient,p_digest:"a".repeat(64),p_actor:owner}));
});
test("Studio blocks other origins, non-owners, out-of-scope previews, and disabled settings",async()=>{
  const f=setup();
  assert.equal((await f.route.POST(request("approval="+"a".repeat(64),{origin:"https://another.example.invalid"}),ctx)).status,403);
  assert.equal(f.calls.reads,0);
  assert.equal((await setup({auth:{ok:false}}).route.GET(request(),ctx)).status,403);
  assert.notEqual((await setup({scope:[other]}).route.GET(request(),ctx)).status,200);
  assert.equal((await setup({enabled:"false"}).route.GET(request(),ctx)).status,404);
});
test("expired, altered, forged and malformed forms cannot be approved",async()=>{
  const f=setup();const proof=await preview(f);
  assert.equal((await f.route.POST(request("approval="+proof+"&actor="+other),ctx)).status,400);
  assert.equal((await f.route.POST(request("approval="+proof+"&approval="+proof),ctx)).status,400);
  f.snapshot.to_email="changed@example.invalid";
  assert.equal((await f.route.POST(request("approval="+proof),ctx)).status,409);
  f.snapshot.expires_at=new Date(Date.now()-1000).toISOString();
  assert.equal((await f.route.POST(request("approval="+proof),ctx)).status,409);
  assert.equal(f.calls.records.length,0);
  const privateLink=setup({snapshot:{display_text:"https://www.selen-editions.fr/daily/portail/apprenant/invalid"}});
  assert.equal((await privateLink.route.GET(request(),ctx)).status,409);
});

test("a stale owner tab returns safely to the scoped list without recording approval",async()=>{
  const f=setup();const proof=await preview(f);
  f.snapshot.expires_at=new Date(Date.now()-1000).toISOString();
  const expired=await f.route.POST(request("approval="+proof),ctx);
  assert.equal(expired.status,409);
  assert.equal(expired.headers.get("cache-control"),"private, no-store, max-age=0");
  const html=await expired.text();
  assert.ok(html.includes('href="/agent/daily/session-dossiers/'+session+'/relances"'));
  assert.match(html,/Aucun nouvel accord/);
  assert.doesNotMatch(html,/<form|formation@example|name="approval"/);
  assert.equal(f.calls.records.length,0);
  const stranger=await setup({auth:{ok:false}}).route.GET(request(),ctx);
  assert.equal(stranger.status,403);
  assert.doesNotMatch(await stranger.text(),/href=/);
});
