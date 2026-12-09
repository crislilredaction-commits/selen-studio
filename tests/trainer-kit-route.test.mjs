import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import PizZip from "pizzip";

const id = "01724ba3-fcad-47a2-9972-f3b4b1f37f13";
const org = "org-fixture";
const make = () => ({
  auth: {ok: true, userId: "01724ba3-fcad-47a2-9972-f3b4b1f37f16", email: "lil-fixture@example.test"},
  scope: [org],
  session: { id, organisation_id: org, status:"draft", internal_reference:"Formation fictive", trainer_ids:[] },
  dossier: { session_id:id },
  organisation:{ id:org, name:"Organisme fictif" },
  rows:[],
  trainers: [],
  identity: null,
  calls: [],
  queue: { revision: 0 },
  due: [],
});
let fixture = make();
const tableToValue = {
  daily_sessions: "session",
  daily_session_dossiers: "dossier",
  organisations: "organisation",
  daily_session_enrolments: "rows",
  daily_trainer_profiles: "trainers",
  daily_trainer_kit_drafts: "queue",
  daily_trainer_kit_recipient_approvals: "approvalRow",
};
const mock = {
  getClientNotificationSilence:async()=>({paused:Boolean(fixture.paused),organisation:fixture.organisation}),
  providerSend:async(payload,options)=>{
    fixture.delivery={payload,options};
    (fixture.providerCalls ??=[]).push(fixture.delivery);
    if(fixture.lost?.includes(payload.to)) throw Error("Accepté par le faux SDK ; réponse perdue");
    return {data:{id:"fake-provider-id"},error:null};
  },
  requireSupportAgent: async () => fixture.auth,
  isOwnerLil: (mail) => mail==="lil-fixture@example.test",
  getDailyOrganisationIdsForAgent: async () => fixture.scope,
  createSupabaseAdminClient: () => ({
    auth: { admin: { getUserById: async (uid) => ({ data: { user: uid === fixture.trainers[0]?.user_id ? fixture.identity : fixture.identities?.[uid] }, error: null }) } },
    async rpc(name, payload) {
      if (name === "claim_daily_trainer_kit_jobs") {
        fixture.calls.push(["rpc", name, payload.p_organisation_ids]);
        return { data:fixture.due,error:null };
      }
      if (name === "list_due_daily_trainer_kit_recipient_jobs") return {data:fixture.deliveryJobs ?? [],error:null};
      if (name === "reserve_daily_trainer_kit_recipient") {
        const entry=fixture.approval?.p_entries.find(r=>r.trainer_id===payload.p_trainer_id);
        assert.equal(payload.p_session_id,id);
        fixture.attempts ??= [];
        if (!entry || entry.approval_key !== payload.p_approval_key || fixture.attempts.some(r=>r.state!=="skipped" &&
          (r.trainer_id===entry.trainer_id || r.user_id===entry.user_id || r.email_hash===entry.email_hash))) return {data:null,error:null};
        const token="fixture-token-"+(fixture.attempts.length+1);
        fixture.attempts.push({...entry,token,state:"reserved"});
        return {data:token,error:null};
      }
      if (name === "finish_daily_trainer_kit_recipient") {
        const row=fixture.attempts.find(r=>r.token===payload.p_token);
        assert.equal(row.state,"reserved");
        row.state=payload.p_state;
        fixture.deliveryState=payload.p_state;
        fixture.deliveryProviderId=payload.p_provider_id;
        return {data:true,error:null};
      }
      if (name === "approve_daily_trainer_kit_recipients") {
        fixture.approval = payload;
        return {data:true,error:null};
      }
      assert.equal(name, "freeze_daily_trainer_kit");
      fixture.calls.push(["rpc",name,payload.p_fingerprint]);
      if (fixture.queue.fingerprint !== payload.p_fingerprint) {
        fixture.queue = {revision: payload.p_revision + 1, fingerprint: payload.p_fingerprint, archive_base64: payload.p_archive_base64};
      }
      return {data:true,error:null};
    },
    from(name) {
      fixture.calls.push(["from",name]);
      assert.ok(name in tableToValue, name);
      let recipientId;
      const q = { then: (finish) => Promise.resolve({ data:
        name==="daily_trainer_kit_recipient_approvals"
          ? fixture.approval?.p_entries.find(r=>r.trainer_id===recipientId) ?? null
          : fixture[tableToValue[name]], error:null }).then(finish) };
      for (const f of ["select","eq","in","order","maybeSingle"]) {
        q[f] = (...args) => { fixture.calls.push([f,name,...args]); if(f==="eq"&&args[0]==="trainer_id")recipientId=args[1]; return q; };
      }
      return q;
    },
  }),
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "resend")
      return {url:"data:text/javascript,"+encodeURIComponent('export class Resend { emails = { send: (...args) => globalThis.__kitFixtureMocks.providerSend(...args) }; }'),shortCircuit:true};
    if (["@/lib/server/dailyTrainerKitEmail","@/lib/server/dailyTrainerKitApproval","@/lib/daily/trainerEmergencyDeliveryWindow","@/lib/server/dailyTrainerKitDispatch"].includes(specifier) || specifier === "@/lib/server/dailyTrainerKitMaterialisation" || specifier === "@/lib/daily/trainerEmergencyKit" || specifier === "@/lib/daily/trainerEmergencyKitSession" || specifier === "@/lib/daily/trainerEmergencyDeliveryDraft") {
      return {url:new URL("../src/"+specifier.slice(2)+".ts", import.meta.url).href,shortCircuit:true};
    }
    const symbols = {
      "@/app/agent/api/support/_utils":"requireSupportAgent",
      "@/lib/ownerLil":"isOwnerLil",
      "@/lib/server/clientNotificationSilence":"getClientNotificationSilence",
      "@/lib/server/dailyOrganisationScope":"getDailyOrganisationIdsForAgent",
      "@/lib/server/supabaseAdmin":"createSupabaseAdminClient",
    };
    if(specifier in symbols) {
      const symbol = symbols[specifier];
      const ownerExport = symbol === "isOwnerLil" ? ' export const LIL_OWNER_EMAIL = "lil-fixture@example.test";' : "";
      return {url:"data:text/javascript,"+encodeURIComponent(`export const ${symbol} = globalThis.__kitFixtureMocks.${symbol};${ownerExport}`),shortCircuit:true};
    }
    return next(specifier,context);
  },
});
globalThis.__kitFixtureMocks=mock;
const { GET, POST } = await import("../src/app/agent/daily/session-dossiers/[id]/kit-secours/route.ts");
const { POST: worker } = await import("../src/app/api/internal/daily/trainer-kit/route.ts");
const { GET: review, POST: approve } = await import("../src/app/agent/daily/session-dossiers/[id]/kit-secours/accord/route.ts");
const { readCurrentTrainerKitReview } = await import("../src/lib/server/dailyTrainerKitApproval.ts");
const { dispatchApprovedTrainerKit } = await import("../src/lib/server/dailyTrainerKitDispatch.ts");
const { POST: sendWorker } = await import("../src/app/api/internal/daily/trainer-kit-delivery/route.ts");
hooks.deregister();
const request = () => GET(new Request("https://example.test/kit"), {params:Promise.resolve({id})});

test("un non-propriétaire ne consulte pas la base", async () => {
  fixture=make(); fixture.auth.email="autre-agent@example.test";
  assert.equal((await request()).status,403);
  assert.deepEqual(fixture.calls,[]);
});

test("l’absence de périmètre bloque l’accès avant la consultation", async () => {
  fixture=make(); fixture.scope=[];
  assert.equal((await request()).status,404);
  assert.deepEqual(fixture.calls,[]);
});

test("session brouillon existante sans inscrit : ZIP privé de sept PDF sans écriture", async () => {
  fixture=make();
  const response=await request();
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-type"),"application/zip");
  assert.match(response.headers.get("cache-control"),/private, no-store/);
  const bytes=new Uint8Array(await response.arrayBuffer());
  const files=Object.keys(new PizZip(bytes).files).filter(x=>x.endsWith(".pdf"));
  assert.equal(files.length,7);
  assert.ok(files.every(x=>x.startsWith("02_Vierge/")));
  assert.ok(fixture.calls.some(x=>x[0]==="in" && x[1]==="daily_sessions" && x[2]==="organisation_id" && x[3].includes(org)));
});

test("un dossier non préparé ou une session annulée ne rend aucun document", async () => {
  fixture=make(); fixture.dossier=null;
  assert.equal((await request()).status,404);
  fixture=make(); fixture.session.status="cancelled";
  assert.equal((await request()).status,404);
});

const trainerId = "01724ba3-fcad-47a2-9972-f3b4b1f37f14";
const draft = () => GET(new Request("https://example.test/kit?format=brouillon"), { params: Promise.resolve({id}) });
const setupTrainer = () => {
  fixture=make();
  fixture.session.trainer_ids=[trainerId];
  fixture.trainers=[{ id:trainerId, display_name:"Formateur fictif", user_id:"fixture", active:true, status:"validated", professional_email:"prof@example.test" }];
  fixture.identity={ email:"prof@example.test",email_confirmed_at:"2026-11-01T10:00:00Z" };
};

test("le brouillon identifie un seul destinataire confirmé et la pièce jointe exacte",async () => {
  setupTrainer();
  const response=await draft();
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/private, no-store/);
  const zip=new PizZip(new Uint8Array(await response.arrayBuffer()));
  const manifest=JSON.parse(zip.file("version.json").asText());
  assert.equal(manifest.to,"prof@example.test");
  assert.equal(manifest.sessionId,id);
  assert.equal(manifest.trainerId,trainerId);
  assert.match(manifest.fingerprint,/^[0-9a-f]{64}$/);
  const kit=zip.file(manifest.attachment.filename).asUint8Array();
  assert.equal(manifest.attachment.sha256,createHash("sha256").update(kit).digest("hex"));
  assert.equal(manifest.attachment.size,kit.length);
  assert.match(zip.file("BROUILLON-A-VALIDER.txt").asText(),/AUCUN ENVOI/);
  assert.equal(Object.keys(new PizZip(kit).files).filter(x=>x.endsWith(".pdf")).length,7);
  assert.ok(fixture.calls.some(x=>x[0]==="eq" && x[1]==="daily_trainer_profiles" && x[2]==="organisation_id" && x[3]===org));
});

test("brouillon privé imprimable sans formateur vérifié, aucune candidature à l’envoi", async () => {
  const read = async () => {
    const response=await draft();
    assert.equal(response.status,200);
    assert.match(response.headers.get("cache-control"),/private, no-store/);
    const zip=new PizZip(new Uint8Array(await response.arrayBuffer()));
    const manifest=JSON.parse(zip.file("destinataires.json").asText());
    assert.match(zip.file("BROUILLON-A-VALIDER.txt").asText(),/Aucun formateur vérifié/);
    const inner=Object.keys(zip.files).find((file)=>file.startsWith("Kit_secours_"));
    assert.equal(Object.keys(new PizZip(zip.file(inner).asUint8Array()).files).filter(x=>x.endsWith(".pdf")).length,7);
    return manifest;
  };
  fixture=make();
  assert.deepEqual(await read(),{versions:[],blocked:[]});
  assert.equal((await request()).status,200);
  setupTrainer(); fixture.session.trainer_ids.push("01724ba3-fcad-47a2-9972-f3b4b1f37f15");
  assert.equal((await draft()).status,200,"sans bloquer le formateur vérifié");
  setupTrainer(); fixture.identity.email="other@example.test";
  assert.deepEqual((await read()).versions,[]);
  setupTrainer(); fixture.identity.email_confirmed_at=null;
  assert.deepEqual((await read()).versions,[]);
  fixture.auth.email="autre-agent@example.test";
  assert.equal((await draft()).status,403);
});

test("une modification du destinataire ou des pièces donne une référence différente",async () => {
  setupTrainer();
  const getManifest=async()=>JSON.parse(new PizZip(new Uint8Array(await (await draft()).arrayBuffer())).file("version.json").asText());
  const first=await getManifest();
  fixture.trainers[0].professional_email="new@example.test";
  fixture.identity.email="new@example.test";
  const second=await getManifest();
  assert.notEqual(first.fingerprint,second.fingerprint);
  fixture.rows.push({organisation_id:org,session_id:id,learner_id:"synthetic",status:"confirmed",daily_learners:{id:"synthetic",organisation_id:org,first_name:"Élève",last_name:"Fictif"}});
  const third=await getManifest();
  assert.notEqual(second.attachment.sha256,third.attachment.sha256);
  assert.notEqual(second.fingerprint,third.fingerprint);
});

test("frontière Studio : l’archivage POST est idempotent et le GET refuse une version dépassée", async () => {
  setupTrainer();
  const context = { params: Promise.resolve({id}) };
  const freeze = (origin) => POST(new Request("https://example.test/kit", {method:"POST", headers:{origin}}), context);
  const frozen = () => GET(new Request("https://example.test/kit?format=version"),context);
  assert.equal((await frozen()).status,409);
  assert.equal((await freeze("https://elsewhere.test")).status,403);
  const first = await freeze("https://example.test");
  assert.equal(first.status,200);
  assert.equal(fixture.queue.revision,1);
  assert.deepEqual(await first.arrayBuffer(),await (await frozen()).arrayBuffer());
  assert.equal((await freeze("https://example.test")).status,200);
  assert.equal(fixture.queue.revision,1);
  fixture.trainers[0].professional_email="new@example.test";
  fixture.identity.email="new@example.test";
  assert.equal((await frozen()).status,409);
  assert.equal((await freeze("https://example.test")).status,200);
  assert.equal(fixture.queue.revision,2);
  assert.equal((await frozen()).status,200);
  fixture.identity.email_confirmed_at=null;
  assert.equal((await frozen()).status,409);
  fixture.queue=null;
  assert.equal((await freeze("https://example.test")).status,404);
});

test("un formulaire public pending est exclu mais une inscription manuelle pending est incluse",async () => {
  setupTrainer();
  fixture.rows.push({organisation_id:org,session_id:id,learner_id:"synthetic",status:"pending",source:"public_form",daily_learners:{id:"synthetic",organisation_id:org,first_name:"Élève",last_name:"Fictif"}});
  const pack = new PizZip(new Uint8Array(await (await draft()).arrayBuffer()));
  const manifest = JSON.parse(pack.file("version.json").asText());
  const pdfs = Object.keys(new PizZip(pack.file(manifest.attachment.filename).asUint8Array()).files).filter(x=>x.endsWith(".pdf"));
  assert.equal(pdfs.length,7);
  assert.ok(pdfs.every(x=>x.startsWith("02_Vierge/")));
  fixture.rows[0].source = "manual";
  const updated = new PizZip(new Uint8Array(await (await draft()).arrayBuffer()));
  const current = JSON.parse(updated.file("version.json").asText());
  const currentFiles = Object.keys(new PizZip(updated.file(current.attachment.filename).asUint8Array()).files).filter(x=>x.endsWith(".pdf"));
  assert.equal(currentFiles.filter(x=>x.startsWith("01_Inscrits/")).length,7);
  assert.equal(currentFiles.filter(x=>x.startsWith("02_Vierge/")).length,7);
});


test("worker interne : fermé sans secret, limité au périmètre et ZIP récupéré dans Studio", async (t) => {
  const keys = ["CRON_SECRET", "SELEN_TRAINER_KIT_PREPARE_ENABLED"];
  const before = Object.fromEntries(keys.map((name) => [name, process.env[name]]));
  t.after(() => { for (const name of keys) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  } });
  delete process.env.SELEN_TRAINER_KIT_PREPARE_ENABLED;
  const callWorker = (token) => worker(new Request("https://example.test/api/internal/daily/trainer-kit",
    { method:"POST", headers:{ authorization:`Bearer ${token}` } }));
  setupTrainer();
  fixture.due = [{session_id:id,organisation_id:org}];
  delete process.env.CRON_SECRET;
  assert.equal((await callWorker("test-secret")).status,401);
  process.env.CRON_SECRET = "test-secret";
  assert.deepEqual(await (await callWorker("test-secret")).json(), { enabled: false });
  process.env.SELEN_TRAINER_KIT_PREPARE_ENABLED = "true";
  assert.equal((await callWorker("nope")).status,401);
  assert.deepEqual(fixture.calls,[]);
  fixture.scope=[];
  assert.equal((await callWorker("test-secret")).status,200);
  assert.deepEqual(fixture.calls,[]);
  fixture.scope=[org];
  fixture.due.unshift({session_id:id,organisation_id:"un autre périmètre"});
  const result = await callWorker("test-secret");
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{claimed:2,prepared:1,deferred:1,failed:0});
  assert.equal(fixture.queue.revision,1);
  const frozen = await GET(new Request("https://example.test/kit?format=version"),{params:Promise.resolve({id})});
  assert.equal(frozen.status,200);
  assert.equal(createHash("sha256").update(Buffer.from(await frozen.arrayBuffer())).digest("hex"),fixture.queue.fingerprint);
  assert.deepEqual(await (await callWorker("test-secret")).json(),{claimed:2,prepared:0,deferred:2,failed:0});
  assert.equal(fixture.queue.revision,1);
  setupTrainer();
  fixture.due = [{session_id:id,organisation_id:org}];
  fixture.identity.email_confirmed_at=null;
  assert.deepEqual(await (await callWorker("test-secret")).json(),{claimed:1,prepared:0,deferred:1,failed:0});
  assert.equal(fixture.queue.revision,0);
});

test("fiche Studio → accord exact → seul le ZIP intérieur atteint le transport simulé et sans doublon",async () => {
  setupTrainer();
  Object.assign(fixture.session,{start_date:"2099-12-10",created_at:"2099-12-09T08:30:00Z",
    updated_at:"2099-12-09T08:30:00Z",schedule_blocks:[{date:"2099-12-10",start:"09:00",end:"12:00"}]});
  const context = {params:Promise.resolve({id})};
  const base = "https://example.test/kit-secours/accord";
  assert.equal((await POST(new Request("https://example.test/kit-secours",{method:"POST",headers:{origin:"https://example.test"}}),context)).status,200);
  const reviewResponse=await review(new Request(base),context);
  assert.equal(reviewResponse.status,200);
  assert.equal(reviewResponse.headers.get("referrer-policy"),"strict-origin");
  const html=await reviewResponse.text();
  assert.match(html,/prof@example\.test/);
  const key=html.match(/name="approval" value="([a-f0-9]{64})"/)[1];
  const inner=await review(new Request(base+"?piece="+html.match(/piece=([a-f0-9]{64})/)[1]),context);
  const files=Object.keys(new PizZip(new Uint8Array(await inner.arrayBuffer())).files);
  assert.ok(files.every(x=>x.startsWith("02_Vierge/") && x.endsWith(".pdf")));
  const submit = (value,origin="https://example.test") => approve(new Request(base,{method:"POST",
    headers:{origin,"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({approval:value})}),context);
  assert.equal((await submit(key,"https://outside.test")).status,403);
  assert.equal((await submit("incorrect")).status,409);
  assert.equal((await submit(key)).status,200);
  assert.equal(fixture.approval.p_entries.length,1);
  const current = () => readCurrentTrainerKitReview(id,[org]);
  const initial = await current();
  let attempts=null, message=null, approvedKey=initial.key, now=initial.window.earliest-1;
  let muted=false;
  const args={
    clock:()=>now,readCurrent:current,readApprovedKey:async()=>approvedKey,notificationsPaused:async()=>muted,
    reserve:async()=>attempts ? null : (attempts="reserved","token"),
    finish:async(_token,state)=>{attempts=state;},
    transport:async(mail)=>{message=mail;throw Error("Fournisseur simulé : réponse perdue après acceptation");},
  };
  assert.equal(await dispatchApprovedTrainerKit(args),"skipped");
  now=initial.window.earliest; muted=true;
  assert.equal(await dispatchApprovedTrainerKit(args),"skipped");
  muted=false;
  assert.equal(await dispatchApprovedTrainerKit(args),"uncertain");
  assert.equal(attempts,"uncertain");
  assert.equal(message.idempotencyKey,"studio-trainer-kit/"+id+"/"+fixture.trainers[0].user_id);
  assert.equal(createHash("sha256").update(message.attachment.content).digest("hex"),initial.attachmentSha);
  assert.equal(await dispatchApprovedTrainerKit(args),"skipped");
  fixture.session.schedule_blocks[0].start="10:00";
  fixture.session.updated_at="2099-12-09T08:32:00Z";
  assert.equal((await submit(key)).status,409);
  assert.equal(await dispatchApprovedTrainerKit(args),"skipped");
  fixture.session.status="archived";
  assert.equal((await review(new Request(base),context)).status,409);
});

test("transport Studio : défaut désactivé, autorisation tardive exacte, organisation silencieuse, double commande sans doublon",async (t) => {
  const names=["SELEN_TRAINER_KIT_SEND_ENABLED","RESEND_API_KEY","CRON_SECRET"];
  const original=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  t.after(()=>{for(const name of names) if(original[name]===undefined) delete process.env[name]; else process.env[name]=original[name];});
  setupTrainer();
  const tomorrow=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
  Object.assign(fixture.session,{start_date:tomorrow,created_at:new Date(Date.now()-60_000).toISOString(),
    updated_at:new Date().toISOString(),schedule_blocks:[{date:tomorrow,start:"23:00",end:"23:30"}]});
  process.env.RESEND_API_KEY="fixture-sdk-key";
  process.env.CRON_SECRET="fixture-worker-key";
  delete process.env.SELEN_TRAINER_KIT_SEND_ENABLED;
  const context={params:Promise.resolve({id})};
  const base="https://example.test/kit-secours/accord";
  const worker=async (key="fixture-worker-key")=>sendWorker(new Request("https://example.test/api/internal/daily/trainer-kit-delivery",
    {method:"POST",headers:{authorization:`Bearer ${key}`}}));
  assert.equal((await worker("incorrect")).status,401);
  assert.deepEqual(await (await worker()).json(),{enabled:false});
  assert.equal((await POST(new Request("https://example.test/kit-secours",{method:"POST",headers:{origin:"https://example.test"}}),context)).status,200);
  const html=await (await review(new Request(base),context)).text();
  const key=html.match(/name="approval" value="([a-f0-9]{64})"/)[1];
  const submit=()=>approve(new Request(base,{method:"POST",headers:{origin:"https://example.test",
    "content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({approval:key})}),context);
  assert.match(await (await submit()).text(),/Aucun e-mail/);
  assert.equal(fixture.delivery,undefined);
  process.env.SELEN_TRAINER_KIT_SEND_ENABLED="true";
  fixture.paused=true;
  fixture.deliveryJobs=[{session_id:id,organisation_id:org,trainer_id:trainerId}];
  assert.deepEqual(await (await worker()).json(),{checked:1,accepted:0,skipped:1,uncertain:0,failed:0});
  assert.equal(fixture.delivery,undefined);
  fixture.paused=false;
  assert.match(await (await submit()).text(),/a accepté 1 kit/);
  assert.equal(fixture.deliveryState,"accepted");
  assert.equal(fixture.deliveryProviderId,"fake-provider-id");
  assert.equal(fixture.delivery.payload.to,"prof@example.test");
  assert.equal(fixture.delivery.options.idempotencyKey,"studio-trainer-kit/"+id+"/"+fixture.trainers[0].user_id);
  assert.doesNotMatch(Object.keys(new PizZip(fixture.delivery.payload.attachments[0].content).files).join(","),/version\.json|BROUILLON/);
  assert.deepEqual(await (await worker()).json(),{checked:1,accepted:0,skipped:1,uncertain:0,failed:0});
});

test("3 formateurs : accord exact en avance, révocation isolée, mails individuels, réponse perdue indépendante",async (t) => {
  const keys=["SELEN_TRAINER_KIT_SEND_ENABLED","RESEND_API_KEY","CRON_SECRET"];
  const before=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  t.after(()=>{for(const k of keys) if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];});
  process.env.SELEN_TRAINER_KIT_SEND_ENABLED="true";
  process.env.RESEND_API_KEY="fixture-sdk-only";
  process.env.CRON_SECRET="fixture-worker-only";
  let now=Date.parse("2026-03-26T14:00:00Z");
  t.mock.method(Date,"now",()=>now);
  setupTrainer();
  Object.assign(fixture.session,{start_date:"2026-03-30",created_at:"2026-03-24T11:00:00Z",
    updated_at:"2026-03-24T15:00:00Z",schedule_blocks:[{date:"2026-03-30",start:"09:00",end:"12:00"}]});
  const b={id:"01724ba3-fcad-47a2-9972-f3b4b1f37f25",user_id:"fixture-b",active:true,status:"validated",display_name:"Formateur B",professional_email:"b@example.test"};
  const c={id:"01724ba3-fcad-47a2-9972-f3b4b1f37f35",user_id:"fixture-c",active:true,status:"validated",display_name:"Formateur C",professional_email:"c@example.test"};
  fixture.trainers.push(b,c);
  fixture.session.trainer_ids.push(b.id,c.id,b.id); // Duplicate UUID is ignored.
  fixture.identities={
    [b.user_id]:{email:b.professional_email,email_confirmed_at:"2026-01-01"},
    [c.user_id]:{email:c.professional_email,email_confirmed_at:null},
  };
  const ctx={params:Promise.resolve({id})};
  const base="https://example.test/kit-secours/accord";
  const freeze=()=>POST(new Request("https://example.test/kit-secours",{method:"POST",headers:{origin:"https://example.test"}}),ctx);
  const page=async()=>await (await review(new Request(base),ctx)).text();
  const token=(html)=>html.match(/name="approval" value="([a-f0-9]{64})"/)[1];
  const submit=(key)=>approve(new Request(base,{method:"POST",headers:{origin:"https://example.test",
    "content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({approval:key})}),ctx);
  const worker=async()=>await (await sendWorker(new Request("https://example.test/api/internal/daily/trainer-kit-delivery",{
    method:"POST",headers:{authorization:"Bearer fixture-worker-only"},
  }))).json();
  const jobs=()=>fixture.session.trainer_ids.map(trainer_id=>({session_id:id,organisation_id:org,trainer_id}));
  // A collision isn't decided by the ordering of trainer identities.
  c.professional_email=b.professional_email;
  assert.equal((await freeze()).status,200);
  let html=await page();
  assert.match(html,/prof@example\.test/);
  assert.doesNotMatch(html,/b@example\.test/);
  assert.match(html,/Formateur B/);
  assert.match(html,/Formateur C/);
  const firstToken=token(html);
  c.professional_email="c@example.test";
  assert.equal((await freeze()).status,200);
  html=await page();
  assert.match(html,/b@example\.test/);
  assert.match(html,/Formateur C/);
  assert.doesNotMatch(html,/c@example\.test/);
  assert.equal((await submit(firstToken)).status,409,"liste exacte changée");
  assert.equal((await submit(token(html))).status,200);
  assert.equal(fixture.approval.p_entries.length,2);
  // Then approve a three-trainer list, and revoke C before the scheduled dispatch.
  fixture.identities[c.user_id].email_confirmed_at="2026-01-01";
  assert.equal((await freeze()).status,200);
  assert.equal((await submit(token(await page()))).status,200);
  assert.equal(fixture.approval.p_entries.length,3);
  fixture.identities[c.user_id].email_confirmed_at=null;
  assert.equal(fixture.approval.p_earliest,"2026-03-27T08:00:00.000Z");
  assert.equal(fixture.approval.p_cutoff,"2026-03-30T07:00:00.000Z");
  fixture.deliveryJobs=jobs().slice(0,3);
  assert.equal((await worker()).accepted,0,"aucun e-mail à l’accord anticipé");
  assert.equal(fixture.providerCalls,undefined);
  now=Date.parse("2026-03-27T08:00:00Z");
  fixture.paused=true;
  assert.equal((await worker()).accepted,0);
  assert.equal(fixture.providerCalls,undefined);
  fixture.paused=false;
  fixture.lost=["prof@example.test"];
  const first=await worker();
  assert.deepEqual(first,{checked:3,accepted:1,skipped:1,uncertain:1,failed:0});
  assert.deepEqual(fixture.providerCalls.map(({payload})=>payload.to),["prof@example.test","b@example.test"]);
  for(const {payload} of fixture.providerCalls) {
    assert.equal(payload.cc,undefined);
    assert.equal(payload.bcc,undefined);
    const attached=new PizZip(payload.attachments[0].content);
    assert.ok(Object.keys(attached.files).every(name=>name.endsWith(".pdf")));
  }
  assert.notEqual(fixture.providerCalls[0].options.idempotencyKey,fixture.providerCalls[1].options.idempotencyKey);
  assert.equal((await worker()).accepted,0);
  assert.equal(fixture.providerCalls.length,2);
  // A newly verified account needs a new review; changing a sent trainer's email
  // cannot cause a second send to that identity; revoke B without blocking C.
  fixture.identities[c.user_id].email_confirmed_at="2026-01-01";
  c.professional_email="c2@example.test";
  fixture.identities[c.user_id].email="c2@example.test";
  fixture.identities[b.user_id].email_confirmed_at=null;
  fixture.trainers[0].professional_email="updated@example.test";
  fixture.identity.email="updated@example.test";
  assert.equal((await worker()).accepted,0);
  assert.equal((await freeze()).status,200);
  html=await page();
  assert.match(html,/Formateur B/);
  assert.match(html,/c2@example\.test/);
  assert.equal((await submit(token(html))).status,200);
  assert.deepEqual(fixture.providerCalls.map(({payload})=>payload.to),["prof@example.test","b@example.test","c2@example.test"]);
  now=Date.parse("2026-03-30T07:00:00Z");
  assert.equal((await worker()).accepted,0,"coupure stricte au début");
});
