import { createHash } from 'node:crypto';
import { PDFDocument,StandardFonts,rgb } from 'pdf-lib';
export const pdfHash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const parDate=now=>new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',year:'numeric'}).format(now);
const time=s=>typeof s==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d(?::00(?:\.0+)?)?$/.test(s)?Number(s.slice(0,2))*60+Number(s.slice(3,5)):NaN;
const norm=(s,max)=>typeof s==='string' ? s.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/gu,' ').trim().slice(0,max) : '';
export function checkHours({e,session,slots,records,minutes,today}){
 if(!e||!session||e.session_id!==session.id||e.organisation_id!==session.organisation_id||
  ['declined','cancelled','canceled','abandoned'].includes(e.status)||
  ['cancelled','canceled','archived'].includes(session.status)||session.modality!=='presentiel'||
  !session.end_date||session.end_date>today||!session.start_date||
  !Number.isInteger(minutes)||minutes<=0)return false;
 const relevant=slots.filter(s=>s.status!=='cancelled');
 if(!relevant.length)return false;
 const dayLimits=new Map();
 let total=0;
 for(const s of relevant){
  if(s.session_id!==session.id||s.organisation_id!==session.organisation_id||s.slot_date<session.start_date||s.slot_date>session.end_date||s.slot_date>=today||!['draft','open','closed','locked'].includes(s.status)) return false;
  const same=records.filter(r=>r.slot_id===s.id&&r.enrolment_id===e.id);
  if(same.length!==1||same[0].status!=='present'||!same[0].signed_at||!same[0].signature_storage_path||
     same[0].organisation_id!==e.organisation_id||same[0].session_id!==session.id)return false;
  const start=time(s.starts_at),end=time(s.ends_at);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return false;
  const intervals=dayLimits.get(s.slot_date)??[];
  if(intervals.some(([a,b])=>a<end&&start<b))return false;
  intervals.push([start,end]);dayLimits.set(s.slot_date,intervals);
  total+=end-start;
 }
 // Reject gaps against the declared teaching days, not against intervening weekends.
 const scheduled=Array.isArray(session.schedule_blocks)?session.schedule_blocks:[];
 if(!scheduled.length||scheduled.some(b=>!b?.date||!dayLimits.has(b.date)))return false;
 return minutes<=total;
}
const fmt=d=>d.split('-').reverse().join('/');
const accent=rgb(.11,.35,.34),ink=rgb(.12,.18,.21),line=rgb(.8,.85,.85);
export async function makeDraft({org,session,learner,trainers,minutes,today}){
 const fields={org:norm(org.legal_name||org.name,150),address:norm(org.administrative_address||org.address,180),siret:norm(org.siret,20).replace(/\s/g,""),signer:norm(org.legal_representative_name,100),learner:norm(learner.first_name+' '+learner.last_name,150),training:norm(session.title,180),venue:norm(session.location_address,220),trainers:trainers.map(s=>norm(s,120)).filter(Boolean).join(', ')};
 if(Object.values(fields).some(x=>!x)||!/^\d{14}$/.test(fields.siret))throw new Error('Données d’attestation incomplètes.');
 const city=norm(org.administrative_address||org.address,180).match(/\b\d{5}\s+(.+)$/u)?.[1]?.trim()??'';
 if(!city||city.length>81)throw new Error('Ville du siège introuvable.');
 const pdf=await PDFDocument.create({updateMetadata:false});pdf.setTitle('Attestation de présence');pdf.setCreator('Selen');
 const page=pdf.addPage([595.276,841.89]);const regular=await pdf.embedFont(StandardFonts.Helvetica);const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
 const t=(value,x,y,size=11,font=regular,color=ink)=>page.drawText(value,{x,y,size,font,color,maxWidth:491,lineHeight:size+4});
 const box=(x,y,w,h)=>page.drawRectangle({x,y,width:w,height:h,borderColor:line,borderWidth:.6});
 t(fields.org,52,785,16,bold,accent);t(fields.address,52,747,10);
 t('SIRET '+fields.siret,52,717,10);t('Attestation de présence',52,675,24,bold);
 t('Je soussigné(e), '+fields.signer+', représentant(e) légal(e) de '+fields.org+', atteste que la personne identifiée ci-dessous a participé à cette action de formation.',52,640);
 const data=[
  ['STAGIAIRE',fields.learner],['FORMATION EN PRÉSENTIEL',fields.training],
  ['DATES DE FORMATION','Du '+fmt(session.start_date)+' au '+fmt(session.end_date)],
  ['FORMATEUR(S)',fields.trainers],['DURÉE EFFECTIVEMENT SUIVIE (HORS PAUSES)',Math.floor(minutes/60)+' h'+(minutes%60?' '+String(minutes%60).padStart(2,'0'):'')]
 ];
 for(let k=0;k<data.length;k++){const y=580-k*47;t(data[k][0],52,y,9,bold,accent);t(data[k][1],52,y-15);}
 t('Dernier jour de formation : '+fmt(session.end_date)+' à '+fields.venue+'.',52,329);
 t('Fait le',52,275);t('à',187,275);
 const form=pdf.getForm();
 for(const [name,value,x,width] of [['date_signature',fmt(today),91,80],['lieu_signature',city,201,290]]){
  const field=form.createTextField(name);field.setText(value);field.addToPage(page,{x,y:269,width,height:20,font:regular,borderColor:line,borderWidth:.4,textColor:ink});
 }
 t(fields.signer,52,231,11,bold);t('Signature de la personne habilitée',52,207,10);box(52,85,491,104);
 const bytes=Buffer.from(await pdf.save());
 return {bytes,sha:pdfHash(bytes),label:fields.learner+' | '+fields.training+' | '+fmt(session.end_date),city};
}
