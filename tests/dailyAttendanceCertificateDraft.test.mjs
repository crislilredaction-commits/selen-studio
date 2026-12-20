import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument} from 'pdf-lib';
import {checkHours,makeDraft,parDate} from '../src/lib/server/attendance-certificate-draft.mjs';
function f(){
 const org={id:'org-fictif',name:'Organisme fictif',siret:'12345678901234',address:'1 rue Fictive, 62570 Hallines',legal_representative_name:'Jeanne Exemple'};
 const session={id:'s',organisation_id:org.id,modality:'presentiel',status:'draft',start_date:'2026-11-09',end_date:'2026-11-10',location_address:'2 rue du Test, 62500 Saint-Omer',title:'Formation fictive',schedule_blocks:[{date:'2026-11-09'},{date:'2026-11-10'}]};
 const e={id:'e',session_id:session.id,organisation_id:org.id,status:'confirmed'};
 const slots=session.schedule_blocks.map(({date},i)=>({id:String(i),session_id:session.id,organisation_id:org.id,slot_date:date,starts_at:'09:00:00',ends_at:'18:00:00',status:i?'open':'draft'}));
 const records=slots.map(s=>({slot_id:s.id,enrolment_id:e.id,organisation_id:org.id,session_id:session.id,status:'present',signed_at:'2026-11-10T18:00:00Z',signature_storage_path:'fixture-only'}));
 return {org,session,e,slots,records,minutes:960,today:'2026-12-20',learner:{first_name:'Camille',last_name:'Fictive'},trainers:['Jeanne Exemple']};
}
test('passées et signées même si libellé ancien open/draft ; heures nettes revues',()=>assert.equal(checkHours(f()),true));
for(const [title,mutate] of [
 ['preuve absente',x=>x.records[0].signature_storage_path=null],['retour en attente',x=>x.records[0].status='pending'],
 ['preuve autre OF',x=>x.records[0].organisation_id='other'],['inscription abandonnée',x=>x.e.status='abandoned'],
 ['au-delà des heures signées',x=>x.minutes=1081],['jour de formation manquant',x=>{x.slots.pop();x.records.pop();}],
 ['jusqu’au jour même inclus pas de clôture présumée',x=>x.today='2026-11-10'],
 ['doublon',x=>x.records.push(x.records[0])]
]) test(title,()=>{const x=f();mutate(x);assert.equal(checkHours(x),false)});
test('prévisualisation et dépôt : mêmes octets et champs, sans autre stagiaire',async()=>{
 const x=f(),a=await makeDraft(x),b=await makeDraft(x);
 assert.equal(a.sha,b.sha);assert.equal(a.city,'Hallines');assert.match(a.label,/Camille Fictive/);
 const pdf=await PDFDocument.load(a.bytes);
 assert.equal(pdf.getForm().getTextField('date_signature').getText(),'20/12/2026');
 assert.equal(pdf.getForm().getTextField('lieu_signature').getText(),'Hallines');
 assert.equal(pdf.getPageCount(),1);
 assert.notEqual((await makeDraft({...x,minutes:950})).sha,a.sha);
 assert.equal(parDate(new Date('2026-12-20T23:15:00Z')),'2026-12-21');
});
