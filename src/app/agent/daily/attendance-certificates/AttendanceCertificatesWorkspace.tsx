"use client";
import {useEffect,useState} from "react";
type Choice={id:string;name:string};
type Selection={id:string;label:string};
type Preview={recipient:string;manifest:string;items:{label:string;preview:string;sha:string}[]};
type Item={id:string;label:string;signedAt:string|null};
const endpoint="/agent/api/daily/attendance-certificates";
export default function AttendanceCertificatesWorkspace() {
 const [orgs,setOrgs]=useState<Choice[]>([]),[org,setOrg]=useState(""),[options,setOptions]=useState<Selection[]>([]),
 [hours,setHours]=useState<Record<string,string>>({}),[preview,setPreview]=useState<Preview|null>(null),
 [opened,setOpened]=useState<Record<string,boolean>>({}),[review,setReview]=useState(false),[error,setError]=useState(""),
 [busy,setBusy]=useState(false),[batch,setBatch]=useState(""),[stagedLink,setStagedLink]=useState(""),[items,setItems]=useState<Item[]>([]);
 const query=(batchId:string)=>new URLSearchParams({organisation_id:org,batch:batchId}).toString();
 async function get(url:string,signal?:AbortSignal){const r=await fetch(url,{cache:"no-store",signal});const x=await r.json();if(!r.ok)throw new Error(x.error||"Opération indisponible.");return x;}
 function clear(){setPreview(null);setOpened({});setReview(false);setStagedLink("");setItems([]);}
 useEffect(()=>{const a=new AbortController();void get(endpoint,a.signal).then(d=>setOrgs(d.organisations??[])).catch(e=>{if(!a.signal.aborted)setError(e.message)});return()=>a.abort();},[]);
 useEffect(()=>{setOptions([]);setHours({});clear();setBatch("");if(!org)return;const a=new AbortController();void get(endpoint+"?organisation_id="+encodeURIComponent(org),a.signal).then(d=>setOptions(d.candidates??[])).catch(e=>{if(!a.signal.aborted)setError(e.message)});return()=>a.abort();},[org]);
 async function act(action:"preview"|"stage"){
  setError("");setBusy(true);
  try{
   const items=Object.entries(hours).filter(([,n])=>n.trim()).map(([enrolment_id,n])=>({enrolment_id,minutes:Number(n)}));
   const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({organisation_id:org,action,items,manifest:preview?.manifest,reviewed:review})});
   const data=await res.json();if(!res.ok)throw new Error(data.error||"Opération indisponible.");
   if(action==="preview"){setPreview(data);setOpened({});setReview(false);}else{
    setBatch(data.batch);setStagedLink(data.link);setPreview(null);setReview(false);
   }
  }catch(e){setError(e instanceof Error?e.message:"Opération indisponible.");}
  finally{setBusy(false);}
 }
 function open(bytes:string,sha:string){
  const pdf=new Uint8Array(Array.from(atob(bytes),c=>c.charCodeAt(0)));
  const href=URL.createObjectURL(new Blob([pdf],{type:"application/pdf"}));
  window.open(href,"_blank","noopener,noreferrer");setTimeout(()=>URL.revokeObjectURL(href),60000);
  setOpened(x=>({...x,[sha]:true}));
 }
 async function refresh(){
  setError("");setBusy(true);
  try{const x=await get(endpoint+"?"+query(batch));setItems(x.items??[]);}
  catch(e){setError(e instanceof Error?e.message:"Lot indisponible.");}
  finally{setBusy(false);}
 }
 const allOpened=Boolean(preview?.items.every(f=>opened[f.sha]));
 return <main className="p-6 mx-auto max-w-4xl space-y-4">
  <h1 className="text-xl font-semibold">Attestations de présence</h1>
  <p>Préparer et déposer un lot privé à signer. Aucun e-mail n’est envoyé depuis cet écran.</p>
  {error&&<p role="alert">{error}</p>}
  <label>Organisme <select value={org} disabled={busy} onChange={e=>{setError("");setOrg(e.target.value)}}>
   <option value="">Choisir un organisme</option>{orgs.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
  </select></label>
  {org&&<section aria-label="Sélection des attestations">
   <h2>Sessions terminées</h2><p>Renseignez uniquement les durées que vous avez vérifiées, hors pauses. Laissez vide si les preuves manquent.</p>
   <ul>{options.map(e=><li key={e.id}><label>{e.label} — minutes <input type="number" disabled={busy} value={hours[e.id]??""} onChange={event=>{clear();setHours(x=>({...x,[e.id]:event.target.value}));}} min={1} max={6000} step={1}/></label></li>)}</ul>
   <button type="button" disabled={busy||!Object.values(hours).some(x=>x.trim())} onClick={()=>void act("preview")}>Prévisualiser le lot</button>
  </section>}
  {preview&&<section aria-label="Vérification avant dépôt">
   <h2>Vérifier les versions exactes</h2><p>Signataire : {preview.recipient}</p>
   {preview.items.map(p=><p key={p.sha}><button type="button" disabled={busy} onClick={()=>open(p.preview,p.sha)}>Ouvrir {p.label} {opened[p.sha]?"✓":""}</button></p>)}
   <label><input type="checkbox" disabled={busy||!allOpened} checked={review} onChange={e=>setReview(e.target.checked)}/> J’ai vérifié ces PDF et leur destinataire.</label>
   <button type="button" disabled={busy||!allOpened||!review} onClick={()=>void act("stage")}>Déposer sans envoyer</button>
  </section>}
  {stagedLink&&<p role="status">Lot privé prêt. Aucun e-mail envoyé. Lien à transmettre après validation : <input readOnly value={stagedLink} aria-label="Lien privé de signature"/></p>}
  {org&&<section aria-label="Consulter le retour de signature">
   <h2>Récupérer un lot</h2>
   <label>Référence du lot <input value={batch} disabled={busy} onChange={e=>{setItems([]);setBatch(e.target.value)}}/></label>
   <button type="button" disabled={!batch||busy} onClick={()=>void refresh()}>Vérifier les signatures</button>
   <ul>{items.map(i=><li key={i.id}>{i.label} : {i.signedAt?<a href={endpoint+"?"+query(batch)+"&item="+encodeURIComponent(i.id)}>Télécharger le PDF signé</a>:"en attente"}</li>)}</ul>
  </section>}
 </main>;
}
