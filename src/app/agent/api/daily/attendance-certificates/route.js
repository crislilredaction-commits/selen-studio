import { requireLilOwner } from '@/app/agent/api/support/_utils';
import { getDailyOrganisationIdsForAgent } from '@/lib/server/dailyOrganisationScope';
import { createSupabaseAdminClient } from '@/lib/server/supabaseAdmin';
import { checkHours, makeDraft, parDate, pdfHash } from '@/lib/server/attendance-certificate-draft.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
const op=(body,status=200)=>Response.json(body,{status,headers});
const hide=()=>op({error:'Dossier indisponible dans votre périmètre.'},404);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const norm=s=>typeof s==='string'?s.trim().toLowerCase():'';
async function auth(req){
 if(process.env.SELEN_ATTENDANCE_CERTIFICATE_STAGE_ENABLED!=='true')return hide();
 const u=new URL(req.url);
 if(req.headers.has('x-selen-agent-assistance')||u.searchParams.has('assistanceToken')) return hide();
 const a=await requireLilOwner();
 if(!a.ok)return op({error:'Compte propriétaire Studio requis.'},a.status);
 const allowed=await getDailyOrganisationIdsForAgent(a.email);
 return {admin:createSupabaseAdminClient(),allowed};
}
function scoped(result){
 if(result.error)throw new Error('Données indisponibles.');
 return result.data??[];
}
async function prepare(db,orgId,input,today){
 const org=(await db.from('organisations').select('id,name,legal_name,siret,address,administrative_address,legal_representative_name,legal_representative_email').eq('id',orgId).is('archived_at',null).maybeSingle()).data;
 if(!org||!norm(org.legal_representative_email))return null;
 const email=norm(org.legal_representative_email);
 const members=scoped(await db.from('organisation_memberships').select('user_id').eq('organisation_id',orgId).eq('status','active').is('disabled_at',null).limit(101));
 if(!members.length||members.length>100)return null;
 const accounts=await Promise.all(members.map(r=>db.auth.admin.getUserById(r.user_id)));
 if(accounts.some(r=>r.error))return null;
 const matches=accounts.flatMap(r=>r.data?.user&&norm(r.data.user.email)===email&&r.data.user.email_confirmed_at?[r.data.user]:[]);
 if(matches.length!==1)return null;
 const enrolments=scoped(await db.from('daily_session_enrolments').select('id,learner_id,session_id,organisation_id,status').eq('organisation_id',orgId).in('id',input.map(x=>x.enrolment_id)).limit(21));
 if(enrolments.length!==input.length)return null;
 const sessionIds=[...new Set(enrolments.map(e=>e.session_id))],learnerIds=[...new Set(enrolments.map(e=>e.learner_id))];
 async function readVersions(){
  return await Promise.all(enrolments.map(async e=>{
   const r=await db.rpc('daily_attestation_source_version',{p_org:orgId,p_session:e.session_id,p_enrolment:e.id});
   return [e.id,r.error?null:r.data];
  }));
 }
 const versions=new Map(await readVersions());
 if([...versions.values()].some(v=>typeof v!=='string'||!/^([0-9a-f]{64})$/.test(v)))return null;
 const [sessions,learners,slots,records]=await Promise.all([
  db.from('daily_sessions').select('id,organisation_id,formation_id,start_date,end_date,modality,status,location_address,schedule_blocks,trainer_ids').eq('organisation_id',orgId).in('id',sessionIds),
  db.from('daily_learners').select('id,first_name,last_name').eq('organisation_id',orgId).in('id',learnerIds),
  db.from('daily_attendance_slots').select('id,organisation_id,session_id,status,slot_date,starts_at,ends_at').eq('organisation_id',orgId).in('session_id',sessionIds),
  db.from('daily_attendance_records').select('id,organisation_id,session_id,slot_id,enrolment_id,status,signed_at,signature_storage_path').eq('organisation_id',orgId).in('session_id',sessionIds).in('enrolment_id',input.map(x=>x.enrolment_id))
 ]).then(rs=>rs.map(scoped));
 if(sessions.length!==sessionIds.length||learners.length!==learnerIds.length)return null;
 const trainerIds=[...new Set(sessions.flatMap(s=>Array.isArray(s.trainer_ids)?s.trainer_ids:[]))];
 const formationIds=[...new Set(sessions.map(s=>s.formation_id))];
 if(trainerIds.length===0||trainerIds.length>60)return null;
 const [trainers,formations]=await Promise.all([
  db.from('daily_trainer_profiles').select('id,display_name').eq('organisation_id',orgId).in('id',trainerIds),
  db.from('daily_formations').select('id,title,duration_hours').eq('organisation_id',orgId).in('id',formationIds)
 ]).then(rs=>rs.map(scoped));
 if(trainers.length!==trainerIds.length||formations.length!==formationIds.length)return null;
 const docs=[];
 for(const ins of input){
  const e=enrolments.find(x=>x.id===ins.enrolment_id);
  const session=sessions.find(x=>x.id===e.session_id), learner=learners.find(x=>x.id===e.learner_id);
  const formation=formations.find(f=>f.id===session.formation_id);
  const names=(session.trainer_ids??[]).map(id=>trainers.find(t=>t.id===id)?.display_name);
  const minutes=ins.minutes;
  if(!learner?.first_name||!learner?.last_name||!names.length||names.some(n=>!n)||
     !Number.isFinite(Number(formation?.duration_hours))||minutes>Number(formation.duration_hours)*60||
     !checkHours({e,session,slots:slots.filter(s=>s.session_id===e.session_id),records,minutes,today}))return null;
  const draft=await makeDraft({org,session:{...session,title:formation.title},learner,trainers:names,minutes,today});
  docs.push({session_id:session.id,enrolment_id:e.id,draft:{label:draft.label,city:draft.city,minutes,source_version:versions.get(e.id)},
    unsigned_pdf_b64:draft.bytes.toString('base64'),draft_sha:draft.sha});
 }
 if((await readVersions()).some(([id,v])=>v!==versions.get(id)))return null;
 return {email,signer:matches[0].id,docs};
}
export async function POST(req){
 try{
  if(req.headers.get('origin')!==new URL(req.url).origin||!req.headers.get('content-type')?.startsWith('application/json'))return hide();
  const scope=await auth(req);if(scope instanceof Response)return scope;
  const reader=req.body?.getReader();if(!reader)return op({error:'Requête vide.'},400);
  const fragments=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
    if(size>24000){await reader.cancel();return op({error:'Lot trop volumineux.'},413);}fragments.push(value);}
  let inData;try{inData=JSON.parse(Buffer.concat(fragments).toString('utf8'));}catch{return op({error:'Requête invalide.'},400);}
  const {organisation_id:orgId,items,action}=inData??{};
  if(!uuid.test(orgId??'')||!scope.allowed.includes(orgId))return hide();
  if(!['preview','stage'].includes(action)||!Array.isArray(items)||items.length<1||items.length>20||
    items.some(x=>!uuid.test(x?.enrolment_id??'')||!Number.isInteger(x?.minutes)||x.minutes<1||x.minutes>6000)||
    new Set(items.map(x=>x.enrolment_id)).size!==items.length)return op({error:'Sélection invalide.'},400);
  const prepared=await prepare(scope.admin,orgId,items,parDate(new Date()));
  if(!prepared)return op({error:'Présences, heures ou identité du signataire à vérifier. Aucun PDF déposé.'},409);
  const manifest=pdfHash(JSON.stringify([orgId,prepared.signer,prepared.email,prepared.docs.map(d=>[d.enrolment_id,d.draft_sha,d.draft.source_version])]));
  if(action==='preview')return op({recipient:prepared.email,manifest,items:prepared.docs.map(d=>({label:d.draft.label,preview:d.unsigned_pdf_b64,sha:d.draft_sha}))});
  if(inData.reviewed!==true||inData.manifest!==manifest)return op({error:'Le lot a changé. Vérifiez de nouveau les PDF.'},409);
  const r=await scope.admin.rpc('stage_daily_attestation_batch',{p_org:orgId,p_signer:prepared.signer,p_email:prepared.email,p_items:prepared.docs});
  if(r.error||!uuid.test(r.data??''))return op({error:'Lot non confirmé ou déjà déposé. Aucun envoi.'},409);
  return op({batch:r.data,recipient:prepared.email,link:'https://www.selen-editions.fr/client/daily/attestations/'+r.data,state:'staged'});
 }catch{return op({error:'Préparation indisponible. Aucun envoi.'},500);}
}
export async function GET(req){
 try{
  const scope=await auth(req);if(scope instanceof Response)return scope;
  const url=new URL(req.url),orgId=url.searchParams.get('organisation_id'),batch=url.searchParams.get('batch'), item=url.searchParams.get('item');
  if(!orgId&&!batch&&!item){
   if(scope.allowed.length===0)return op({organisations:[]});
   const list=await scope.admin.from('organisations').select('id,name').in('id',scope.allowed).is('archived_at',null).order('name').limit(100);
   return op({organisations:scoped(list)});
  }
  if(!uuid.test(orgId??'')||!scope.allowed.includes(orgId))return hide();
  if(!batch&&!item){
   const sessions=scoped(await scope.admin.from('daily_sessions').select('id,start_date,end_date,formation_id').eq('organisation_id',orgId)
     .eq('modality','presentiel').not('status','in','(cancelled,archived)').lt('end_date',parDate(new Date())).order('end_date',{ascending:false}).limit(75));
   if(!sessions.length)return op({candidates:[]});
   const enrolments=scoped(await scope.admin.from('daily_session_enrolments').select('id,learner_id,session_id').eq('organisation_id',orgId)
     .in('session_id',sessions.map(s=>s.id)).not('status','in','(declined,cancelled,abandoned)').limit(201));
   if(enrolments.length>200)return op({error:'Trop de dossiers. Resserrez la sélection avant d’ouvrir ce lot.'},409);
   if(!enrolments.length)return op({candidates:[]});
   const [learners,formations]=await Promise.all([
     scope.admin.from('daily_learners').select('id,first_name,last_name').eq('organisation_id',orgId).in('id',[...new Set(enrolments.map(e=>e.learner_id))]),
     scope.admin.from('daily_formations').select('id,title').eq('organisation_id',orgId).in('id',[...new Set(sessions.map(s=>s.formation_id))])
   ]).then(rs=>rs.map(scoped));
   return op({candidates:enrolments.flatMap(e=>{
     const l=learners.find(x=>x.id===e.learner_id),s=sessions.find(x=>x.id===e.session_id),f=formations.find(x=>x.id===s?.formation_id);
     return l&&s&&f?[{id:e.id,label:[l.first_name+' '+l.last_name,f.title,s.end_date].join(' · ')}]:[];
   })});
  }
  if(!uuid.test(batch??''))return hide();
  const query=scope.admin.from('daily_attestation_signing_items');
  if(item){
   if(!uuid.test(item))return hide();
   const r=await query.select('id,signed_at,signed_pdf_b64,signed_pdf_sha').eq('organisation_id',orgId).eq('batch_id',batch).eq('id',item).maybeSingle();
   if(r.error||!r.data?.signed_at||!r.data.signed_pdf_b64)return hide();
   const bytes=Buffer.from(r.data.signed_pdf_b64,'base64');
   if(pdfHash(bytes)!==r.data.signed_pdf_sha)return op({error:'PDF non vérifiable.'},409);
   return new Response(bytes,{headers:{...headers,'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="attestation-signee.pdf"'}});
  }
  const r=await query.select('id,draft,signed_at').eq('organisation_id',orgId).eq('batch_id',batch).limit(21);
  if(r.error||!r.data?.length||r.data.length>20)return hide();
  return op({batch,items:r.data.map(d=>({id:d.id,label:d.draft?.label??'Attestation',signedAt:d.signed_at}))});
 }catch{return op({error:'Dossier indisponible.'},500);}
}
