import DailySessionScheduleReview from "@/components/daily/DailySessionScheduleReview";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";
import { requireSupportAgent } from "@/app/agent/api/support/_utils";
import { isDailyOrganisationInAgentScope } from "@/lib/server/dailyOrganisationScope";
import SelenCard, { SelenCardTitle } from "@/components/ui/SelenCard";
import SelenButton from "@/components/ui/SelenButton";

const statusLabels: Record<string, string> = {
  todo: "À faire",
  in_progress: "En cours",
  to_review: "À vérifier",
  validated: "Validé",
  blocked: "Bloqué",
  not_applicable: "Non applicable",
};

type Props = { params: Promise<{ id: string }> };

async function requireScopedClosureSession(
  sessionId: string,
  agentEmail: string,
  admin: ReturnType<typeof createSupabaseAdminClient>,
) {
  // Une Server Action peut être invoquée directement sans passer par le layout.
  const { data: session, error } = await admin
    .from("daily_sessions")
    .select("id,organisation_id")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw new Error("Vérification du périmètre de session indisponible.");
  if (!session?.organisation_id || !(await isDailyOrganisationInAgentScope(agentEmail, session.organisation_id))) {
    throw new Error("Accès refusé à cette session.");
  }
  return session;
}

function revalidateDossier(sessionId: string) {
  revalidatePath(`/agent/daily/session-dossiers/${sessionId}`);
  revalidatePath(`/agent/daily/session-dossiers/${sessionId}/closure`);
  revalidatePath("/agent/daily/session-dossiers");
  revalidatePath("/agent/daily");
}

async function closeDossier(formData: FormData) {
  "use server";
  const auth = await requireSupportAgent();
  if (!auth.ok) throw new Error(auth.error);
  const sessionId = String(formData.get("session_id") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  if (!sessionId) throw new Error("Session invalide.");

  const admin = createSupabaseAdminClient();
  await requireScopedClosureSession(sessionId, auth.email, admin);
  const { error } = await admin.rpc("daily_close_session_dossier", {
    p_session_id: sessionId,
    p_note: note || null,
    p_validated_by: auth.userId,
  });
  if (error) throw new Error(error.message);
  revalidateDossier(sessionId);
}

async function archiveDossier(formData: FormData) {
  "use server";
  const auth = await requireSupportAgent();
  if (!auth.ok) throw new Error(auth.error);
  const sessionId = String(formData.get("session_id") ?? "");
  if (!sessionId) throw new Error("Session invalide.");

  const admin = createSupabaseAdminClient();
  await requireScopedClosureSession(sessionId, auth.email, admin);
  const { error } = await admin.rpc("daily_archive_session_dossier", { p_session_id: sessionId });
  if (error) throw new Error(error.message);
  revalidateDossier(sessionId);
}

async function reopenDossier(formData: FormData) {
  "use server";
  const auth = await requireSupportAgent();
  if (!auth.ok) throw new Error(auth.error);
  const sessionId = String(formData.get("session_id") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  if (!sessionId) throw new Error("Session invalide.");

  const admin = createSupabaseAdminClient();
  await requireScopedClosureSession(sessionId, auth.email, admin);
  const { error } = await admin.rpc("daily_reopen_session_dossier", {
    p_session_id: sessionId,
    p_note: note || "Réouverture manuelle du dossier de session.",
  });
  if (error) throw new Error(error.message);
  revalidateDossier(sessionId);
}

export default async function SessionClosurePage({ params }: Props) {
  const auth = await requireSupportAgent();
  if (!auth.ok) return <main style={{ padding: 28 }}>Accès refusé.</main>;

  const { id } = await params;
  const admin = createSupabaseAdminClient();
  const { data: session, error: sessionError } = await admin
    .from("daily_sessions")
    .select("id,organisation_id,formation_id,internal_reference,start_date,end_date,schedule_blocks")
    .eq("id", id)
    .maybeSingle();
  if (sessionError) throw new Error("Lecture de la session indisponible.");
  if (!session?.organisation_id) return <main style={{ padding: 28 }}>Dossier introuvable.</main>;
  if (!(await isDailyOrganisationInAgentScope(auth.email, session.organisation_id))) {
    return <main style={{ padding: 28 }}>Accès refusé.</main>;
  }

  const [{ data: dossier, error: dossierError }, { data: items, error: itemsError }] = await Promise.all([
    admin.from("daily_session_dossiers").select("session_id,organisation_id,status,completed_at")
      .eq("session_id", id).eq("organisation_id", session.organisation_id).maybeSingle(),
    admin.from("daily_session_checklist_items").select("id,item_key,label,status,note,position")
      .eq("session_id", id).eq("organisation_id", session.organisation_id).order("position"),
  ]);
  if (dossierError || itemsError) throw new Error("Lecture du dossier de clôture indisponible.");
  if (!dossier) return <main style={{ padding: 28 }}>Dossier introuvable.</main>;

  const [{ data: org }, { data: formation, error: formationError }] = await Promise.all([
    admin.from("organisations").select("name").eq("id", session.organisation_id).maybeSingle(),
    session.formation_id
      ? admin.from("daily_formations").select("title,duration_hours").eq("id", session.formation_id).eq("organisation_id", session.organisation_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const closureItem = (items ?? []).find((item) => item.item_key === "selen_closure_review");
  const upstream = (items ?? []).filter((item) => item.item_key !== "selen_closure_review");
  const blockers = upstream.filter((item) => !["validated", "not_applicable"].includes(item.status));
  const ready = blockers.length === 0;
  const completed = dossier.status === "completed";
  const archived = dossier.status === "archived";
  const closed = completed || archived;

  return (
    <main style={{ maxWidth: 920, margin: "0 auto", padding: 28 }}>
      <p style={{ marginBottom: 12 }}><Link href={`/agent/daily/session-dossiers/${id}/full#apres-formation`}>← Retour à l’étape Après</Link></p>
      <h1 style={{ marginBottom: 4 }}>Revue de clôture Selen</h1>
      <p style={{ marginTop: 0, color: "var(--selen-text2)" }}>
        {formation?.title ?? "Session Daily"} · {org?.name ?? "OF"} · {session.internal_reference || "Sans référence"}
      </p>

      <DailySessionScheduleReview startDate={session.start_date} endDate={session.end_date} scheduleBlocks={session.schedule_blocks}
        durationHours={formation?.duration_hours} unavailable={Boolean(formationError)} />
      <SelenCard>
        <SelenCardTitle>{archived ? "Dossier archivé" : completed ? "Dossier clôturé" : ready ? "Dossier prêt à clôturer" : "Clôture impossible pour le moment"}</SelenCardTitle>
        {closed ? (
          <p style={{ fontSize: 13, color: "var(--selen-text2)" }}>
            La revue Selen est validée{dossier.completed_at ? ` depuis le ${new Date(dossier.completed_at).toLocaleString("fr-FR")}` : ""}. {archived ? "Le dossier est classé en archive logique." : "Il peut maintenant être classé en archive."} Toutes les données et pièces restent conservées et consultables.
          </p>
        ) : ready ? (
          <p style={{ fontSize: 13, color: "var(--selen-text2)" }}>
            Les huit contrôles amont sont validés ou déclarés non applicables. La clôture horodatera le dossier côté serveur et validera le contrôle interne final.
          </p>
        ) : (
          <p style={{ fontSize: 13, color: "var(--selen-text2)" }}>
            {blockers.length} point(s) doivent encore être traités avant la revue finale. La base bloque également toute clôture prématurée, même en dehors de cet écran.
          </p>
        )}
      </SelenCard>

      <section style={{ marginTop: 18 }}>
        <h2>Contrôles de complétude</h2>
        <div style={{ display: "grid", gap: 8 }}>
          {upstream.map((item) => (
            <SelenCard key={item.id}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <strong>{item.label}</strong>
                <span style={{ fontSize: 13 }}>{statusLabels[item.status] ?? item.status}</span>
              </div>
              {item.note ? <p style={{ fontSize: 12, color: "var(--selen-text2)", marginBottom: 0 }}>{item.note}</p> : null}
            </SelenCard>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 18 }}>
        <SelenCard>
          <SelenCardTitle>Contrôle interne final</SelenCardTitle>
          {closed ? (
            <>
              {closureItem?.note ? <p style={{ fontSize: 13 }}><strong>Note de clôture :</strong> {closureItem.note}</p> : null}
              {completed ? (
                <form action={archiveDossier} style={{ marginBottom: 14 }}>
                  <input type="hidden" name="session_id" value={id} />
                  <SelenButton type="submit">Archiver le dossier</SelenButton>
                </form>
              ) : null}
              <form action={reopenDossier} style={{ display: "grid", gap: 10 }}>
                <input type="hidden" name="session_id" value={id} />
                <label style={{ display: "grid", gap: 6, fontSize: 13 }}>
                  Motif de réouverture
                  <input name="note" placeholder="Pourquoi le dossier doit-il être repris ?" />
                </label>
                <div><SelenButton type="submit">Réouvrir le dossier</SelenButton></div>
              </form>
            </>
          ) : (
            <form action={closeDossier} style={{ display: "grid", gap: 10 }}>
              <input type="hidden" name="session_id" value={id} />
              <label style={{ display: "grid", gap: 6, fontSize: 13 }}>
                Note de clôture
                <textarea name="note" rows={4} placeholder="Synthèse du contrôle final, point de vigilance éventuel…" />
              </label>
              <div>
                <SelenButton type="submit" disabled={!ready}>Clôturer le dossier</SelenButton>
              </div>
            </form>
          )}
        </SelenCard>
      </section>
    </main>
  );
}
