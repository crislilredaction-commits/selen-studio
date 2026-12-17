import Link from "next/link";
import { requireLilOwner } from "@/app/agent/api/support/_utils";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";
export default async function AttendanceReminderReviews({params}:{params:Promise<{id:string}>}){
  if(process.env.SELEN_ATTENDANCE_STUDIO_REVIEW_ENABLED!=="true" ||
    (process.env.SELEN_ATTENDANCE_REVIEW_SIGNING_KEY?.length??0)<32)
    return <main><p>La validation des relances n’est pas activée.</p></main>;
  const auth=await requireLilOwner();
  if(!auth.ok) return <main><p>Accès refusé.</p></main>;
  const {id}=await params;
  if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return <main><p>Session introuvable.</p></main>;
  try {
    const scope=await getDailyOrganisationIdsForAgent(auth.email);
    if(!scope.length) return <main><p>Session introuvable.</p></main>;
    const db=createSupabaseAdminClient();
    const session=await db.from("daily_sessions").select("id,organisation_id").eq("id",id).in("organisation_id",scope).maybeSingle();
    if(session.error||!session.data||!scope.includes(session.data.organisation_id))return <main><p>Session introuvable.</p></main>;
    const {data:previews,error}=await db.from("daily_attendance_reminder_review_previews")
      .select("id,recipient_role,subject").eq("session_id",id).eq("organisation_id",session.data.organisation_id)
      .gt("expires_at",new Date().toISOString()).order("created_at",{ascending:false}).limit(30);
    if(error)return <main><p>Les aperçus sont indisponibles.</p></main>;
    return <main style={{maxWidth:960,margin:"2rem auto",padding:"1rem"}}>
      <Link href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}`}>← Retour à la session</Link>
      <h1>Relances d’émargement à vérifier</h1>
      <p>Consultez chaque message avant d’enregistrer un accord. Un aperçu est valable 30 minutes. S’il expire, revenez ici pour ouvrir la dernière version disponible. Cet écran n’envoie aucun e-mail.</p>
      {!previews?.length?<p>Aucun aperçu en cours pour cette session.</p>:<ul>{previews.map(review=><li key={review.id}>
        <Link href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/relances/accord?revision=${encodeURIComponent(review.id)}`}>
          {review.subject} · {review.recipient_role==="trainer"?"Formateur":"Apprenant"}
        </Link>
      </li>)}</ul>}
    </main>;
  }catch{return <main><p>Les aperçus sont indisponibles.</p></main>;}
}
