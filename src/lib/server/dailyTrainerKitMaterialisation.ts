import { createHash } from "node:crypto";
import { createMultiTrainerEmergencyDeliveryDraft, normaliseKitRecipient, type KitTrainer } from "@/lib/daily/trainerEmergencyDeliveryDraft";
import { createTrainingDossierZip, emptyForm, safe } from "@/lib/daily/trainerEmergencyKit";
import { eligibleEmergencyKitSession, getEmergencyKitLearnerNames, kitText } from "@/lib/daily/trainerEmergencyKitSession";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function fail(message: string, status: number) {
  return new Response(message, { status, headers: privateHeaders });
}

export async function materialiseDailyTrainerKit({
  id, organisationIds, format, freeze, background = false,
}: {
  id: string;
  organisationIds: string[];
  format: string | null;
  freeze: boolean;
  background?: boolean;
}) {
  if (!organisationIds.length) return fail("Session introuvable.", 404);
  const admin = createSupabaseAdminClient();
  const result = await admin.from("daily_sessions")
    .select("id,organisation_id,formation_id,status,modality,start_date,end_date,location_address,trainer_ids,internal_reference")
    .eq("id", id).in("organisation_id", organisationIds).maybeSingle();
  if (result.error) return fail("Lecture de la session indisponible.", 503);
  const session = result.data;
  if (!session || !eligibleEmergencyKitSession(session.status)) return fail("Session introuvable.", 404);
  const frozen = format === "version";
  const wantsDraft = freeze || frozen || format === "brouillon" || format === "controle";
  const orgId = session.organisation_id;
  const queued = freeze || frozen
    ? await admin.from("daily_trainer_kit_drafts").select(frozen ? "revision,fingerprint,archive_base64" : "revision,fingerprint")
      .eq("session_id", id).maybeSingle()
    : null;
  if (queued?.error) return fail("Préparation privée indisponible.", 503);
  const stored = queued?.data as { revision: number; fingerprint?: string; archive_base64?: string } | null;
  if ((freeze || frozen) && !stored) return fail("Préparation privée non programmée pour cette session.", 404);
  if (background && stored?.fingerprint) return fail("Brouillon déjà préparé.", 409);
  const trainerIds = Array.isArray(session.trainer_ids)
    ? [...new Set(session.trainer_ids.filter((trainer: unknown): trainer is string => typeof trainer === "string" && /^[\da-f-]{36}$/i.test(trainer)))].sort()
    : [];
  const trainerQuery = trainerIds.length
    ? admin.from("daily_trainer_profiles").select(wantsDraft
      ? "id,display_name,professional_email,user_id,active,status" : "display_name")
      .eq("organisation_id",orgId).in("id",trainerIds)
    : null;
  const [dossier, organisation, formation, enrolments, trainers] = await Promise.all([
    admin.from("daily_session_dossiers").select("session_id").eq("session_id", id).eq("organisation_id", orgId).maybeSingle(),
    admin.from("organisations").select("id,name,legal_name,siret,nda_number,administrative_address,address,administrative_email,administrative_phone,legal_representative_name").eq("id", orgId).maybeSingle(),
    session.formation_id
      ? admin.from("daily_formations").select("title,global_objective,target_audience,prerequisites,duration_hours,modality,access_delays,registration_methods,detailed_program,accessibility,pedagogical_methods,evaluation_methods").eq("id", session.formation_id).eq("organisation_id", orgId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    admin.from("daily_session_enrolments").select("organisation_id,session_id,learner_id,status,source,daily_learners(id,organisation_id,first_name,last_name)").eq("organisation_id", orgId).eq("session_id", id).in("status", ["pending", "confirmed", "completed"]).order("created_at").order("learner_id"),
    trainerQuery
      ? wantsDraft ? trainerQuery : trainerQuery.eq("active",true).eq("status","validated")
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (dossier.error || organisation.error || formation.error || enrolments.error || trainers.error)
    return fail("Données du kit de secours indisponibles.", 503);
  if (!dossier.data || !organisation.data) return fail("Dossier de session introuvable.", 404);
  const trainerRows = (trainers.data ?? []) as unknown as Array<{
    id?: string;
    display_name: string;
    professional_email?: string | null;
    user_id?: string | null;
    active?: boolean | null;
    status?: string | null;
  }>;
  const recipients: KitTrainer[] = [];
  const blocked: {trainerId:string; name:string}[] = [];
  if (wantsDraft) {
    const counts = (values: (string | null | undefined)[]) => {
      const result = new Map<string,number>();
      for (const value of values) if (value) result.set(value,(result.get(value) ?? 0)+1);
      return result;
    };
    const emailCounts = counts(trainerRows.map((row) => normaliseKitRecipient(row.professional_email)));
    const userCounts = counts(trainerRows.map((row) => row.user_id));
    // Verify individually; an unavailable or mismatched identity is never guessed.
    for (const trainerId of trainerIds) {
      const trainer = trainerRows.find((candidate) => candidate.id === trainerId);
      const email = normaliseKitRecipient(trainer?.professional_email);
      const name = trainer?.display_name || `Formateur affecté (${trainerId.slice(-8)})`;
      const identity = trainer?.active === true && trainer.status === "validated" && trainer.user_id && email && emailCounts.get(email) === 1 && userCounts.get(trainer.user_id) === 1
        ? await admin.auth.admin.getUserById(trainer.user_id).catch(() => null) : null;
      const user = identity?.data?.user;
      if (!user?.email_confirmed_at || normaliseKitRecipient(user.email) !== email || !trainer?.user_id || identity?.error) {
        blocked.push({trainerId,name});
        continue;
      }
      recipients.push({trainerId,userId:trainer.user_id,email,name});
    }
    // Only a delivery candidate needs a verified recipient. A private, read-only
    // preview can always be built; keep retrying unverified queues rather than freezing them.
    if (!recipients.length && (freeze || frozen)) return fail("Aucun formateur affecté n’a un compte professionnel vérifié. Aucun envoi possible.",409);
  }
  const org = organisation.data;
  const course = formation.data;
  const form = {
    ...emptyForm(),
    dateActualisation: kitText(session.start_date),
    formationTitre: kitText(course?.title) || kitText(session.internal_reference) || "Formation à compléter",
    formationPublic: kitText(course?.target_audience),
    formationPrerequis: kitText(course?.prerequisites),
    formationObjectifs: kitText(course?.global_objective),
    formationProgramme: kitText(course?.detailed_program),
    formationMethodes: kitText(course?.pedagogical_methods),
    formationEvaluation: kitText(course?.evaluation_methods),
    formationAccessibilite: kitText(course?.accessibility),
    formationDuree: kitText(course?.duration_hours) ? `${kitText(course?.duration_hours)} h` : "",
    formationModalite: kitText(session.modality) || kitText(course?.modality),
    formationModalitesAcces: kitText(course?.registration_methods),
    formationDelaiAcces: kitText(course?.access_delays),
    organismeNom: kitText(org.legal_name) || kitText(org.name),
    organismeAdresse: kitText(org.administrative_address) || kitText(org.address),
    organismeSiret: kitText(org.siret),
    organismeNda: kitText(org.nda_number),
    organismeEmail: kitText(org.administrative_email),
    organismeTelephone: kitText(org.administrative_phone),
    organismeRepresentant: kitText(org.legal_representative_name),
    dateDebut: kitText(session.start_date),
    dateFin: kitText(session.end_date),
    lieu: kitText(session.location_address),
    formateur: wantsDraft ? "" : trainerRows.map((row) => kitText(row.display_name)).filter(Boolean).sort().join(", "),
    beneficiaires: getEmergencyKitLearnerNames(enrolments.data ?? [], orgId, id, wantsDraft),
  };
  const kit = createTrainingDossierZip(form, { emergency: true });
  const base = safe(form.formationTitre);
  let bytes = wantsDraft
    ? createMultiTrainerEmergencyDeliveryDraft({
      sessionId:id, training:form.formationTitre, kitName:`Kit_secours_${base}.zip`,kit,recipients,blocked,
    }) : kit;
  if (stored) {
    const fingerprint = createHash("sha256").update(bytes).digest("hex");
    if (freeze) {
      if (bytes.byteLength > 4_200_000) return fail("Brouillon trop volumineux pour la préparation privée.", 413);
      const saved = await admin.rpc("freeze_daily_trainer_kit", {
        p_session_id: id,
        p_organisation_id: orgId,
        p_revision: stored.revision,
        p_fingerprint: fingerprint,
        p_archive_base64: Buffer.from(bytes).toString("base64"),
      });
      if (saved.error) return fail("Enregistrement du brouillon indisponible.", 503);
      if (!saved.data) return fail("La version a changé. Rechargez le dossier puis réessayez.", 409);
    } else {
      if (!stored.archive_base64 || stored.fingerprint !== fingerprint)
        return fail("Brouillon absent ou dépassé : préparez une nouvelle version.", 409);
      const snapshot = Buffer.from(stored.archive_base64, "base64");
      if (createHash("sha256").update(snapshot).digest("hex") !== fingerprint)
        return fail("Brouillon privé indisponible.", 503);
      bytes = Uint8Array.from(snapshot);
    }
  }
  const filename = wantsDraft ? `Brouillon_kit_secours_${base}.zip` : `Kit_secours_${base}.zip`;
  if (background) return new Response(null, { status: 204, headers: privateHeaders });
  return new Response(Uint8Array.from(bytes).buffer, {
    headers: {
      ...privateHeaders,
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
