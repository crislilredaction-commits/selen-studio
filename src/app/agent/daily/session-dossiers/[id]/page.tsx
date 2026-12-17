import DailySessionScheduleReview from "@/components/daily/DailySessionScheduleReview";
import DailyFormationReview from "@/components/daily/DailyFormationReview";
import Link from "next/link";
import { isOwnerLil } from "@/lib/ownerLil";
import { eligibleEmergencyKitSession } from "@/lib/daily/trainerEmergencyKitSession";
import { requireSupportAgent } from "@/app/agent/api/support/_utils";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export const dynamic = "force-dynamic";

export default async function SessionPreparationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireSupportAgent();
  if (!auth.ok) return <main style={{ padding: 28 }}>Accès refusé.</main>;
  const organisationIds = await getDailyOrganisationIdsForAgent(auth.email);
  const admin = createSupabaseAdminClient();
  const { data: session } = organisationIds.length
    ? await admin.from("daily_sessions").select("id,organisation_id,status,formation_id,start_date,end_date,schedule_blocks").eq("id", id).in("organisation_id", organisationIds).maybeSingle()
    : { data: null };
  if (!session) return <main style={{ padding: 28 }}>Session Daily introuvable dans votre périmètre.</main>;
  const scheduleFormation = session.formation_id
    ? await admin.from("daily_formations").select("duration_hours").eq("id", session.formation_id).eq("organisation_id", session.organisation_id).maybeSingle()
    : null;
  const kitDraft = isOwnerLil(auth.email) && eligibleEmergencyKitSession(session.status)
    ? await admin.from("daily_session_dossiers").select("session_id").eq("session_id", id).eq("organisation_id", session.organisation_id).maybeSingle()
    : null;
  const kitQueue = kitDraft?.data
    ? await admin.from("daily_trainer_kit_drafts").select("session_id,revision").eq("session_id", id).maybeSingle()
    : null;
  const { data: enrolments, error } = await admin
    .from("daily_session_enrolments")
    .select("id,learner_id,status,positioning_status,prerequisites_status,daily_learners(id,organisation_id,first_name,last_name,email)")
    .eq("organisation_id", session.organisation_id)
    .eq("session_id", id)
    .not("status", "in", "(declined,cancelled,abandoned)")
    .order("created_at");
  if (error) throw new Error("Lecture des inscrits indisponible.");
  const safeEnrolments = (enrolments ?? []).filter((enrolment) => {
    const learner = Array.isArray(enrolment.daily_learners) ? enrolment.daily_learners[0] : enrolment.daily_learners;
    return learner?.organisation_id === session.organisation_id && enrolment.learner_id === learner.id;
  });
  return <>
    <DailyFormationReview sessionId={id} />
    <section style={{ maxWidth: 1040, margin: "0 auto 32px", padding: "0 28px" }}>
      <DailySessionScheduleReview startDate={session.start_date} endDate={session.end_date} scheduleBlocks={session.schedule_blocks}
        durationHours={scheduleFormation?.data?.duration_hours} unavailable={Boolean(scheduleFormation?.error)} />
      <nav aria-label="Suivi de fin de session" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        {kitDraft?.data ? <a href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/kit-secours`}>Télécharger le kit de secours (brouillon) ↓</a> : null}
        {kitDraft?.data ? <a href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/kit-secours?format=brouillon`}>Télécharger le brouillon formateur et ses pièces ↓</a> : null}
        {kitQueue?.data ? <form method="post" action={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/kit-secours`}>
          <button type="submit">Préparer et conserver le brouillon privé</button>
        </form> : null}
        {kitQueue?.data && kitQueue.data.revision > 0
          ? <a href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/kit-secours?format=version`}>Télécharger la version conservée ↓</a> : null}
        {kitQueue?.data
          ? <a href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/kit-secours/accord`}>Vérifier les formateurs et approuver les e-mails du kit →</a> : null}
        {isOwnerLil(auth.email) && process.env.SELEN_ATTENDANCE_STUDIO_REVIEW_ENABLED === "true" && (process.env.SELEN_ATTENDANCE_REVIEW_SIGNING_KEY?.length ?? 0) >= 32
          ? <Link href={`/agent/daily/session-dossiers/${encodeURIComponent(id)}/relances`}>Vérifier les relances d’émargement →</Link> : null}
        <Link href={`/agent/daily/session-dossiers/${id}/evaluation`}>Évaluation finale des acquis →</Link>
        <Link href={`/agent/daily/session-dossiers/${id}/satisfaction`}>Satisfaction et retours →</Link>
      </nav>
      <div style={{ border: "1px solid var(--selen-border)", borderRadius: 14, padding: 18, background: "var(--selen-bg2)" }}>
        <h2 style={{ marginTop: 0 }}>Apprenants inscrits ({safeEnrolments.length})</h2>
        {safeEnrolments.length === 0 ? <p style={{ color: "var(--selen-text2)" }}>Aucun apprenant inscrit dans cette session.</p> : <div style={{ display: "grid", gap: 10 }}>
          {safeEnrolments.map((enrolment) => {
            const learner = Array.isArray(enrolment.daily_learners) ? enrolment.daily_learners[0] : enrolment.daily_learners;
            const name = [learner?.first_name, learner?.last_name].filter(Boolean).join(" ") || learner?.email || "Apprenant";
            return <article key={enrolment.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", padding: 12, border: "1px solid var(--selen-border)", borderRadius: 10 }}>
              <div><strong>{name}</strong>{learner?.email ? <p style={{ margin: "4px 0 0", color: "var(--selen-text2)", fontSize: 12 }}>{learner.email}</p> : null}<p style={{ margin: "4px 0 0", fontSize: 12 }}>Inscription : {enrolment.status} · Positionnement : {enrolment.positioning_status} · Prérequis : {enrolment.prerequisites_status}</p></div>
              <Link href={`/agent/daily/learners/${learner?.id}?session=${encodeURIComponent(id)}`}>Ouvrir la fiche apprenant →</Link>
            </article>;
          })}
        </div>}
      </div>
    </section>
  </>;
}

