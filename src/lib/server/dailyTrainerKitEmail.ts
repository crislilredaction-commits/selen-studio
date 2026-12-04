import { LIL_OWNER_EMAIL } from "@/lib/ownerLil";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { Resend } from "resend";
import { getClientNotificationSilence } from "@/lib/server/clientNotificationSilence";
import { readCurrentTrainerKitReview } from "@/lib/server/dailyTrainerKitApproval";
import { dispatchApprovedTrainerKit } from "@/lib/server/dailyTrainerKitDispatch";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export function trainerKitSendingEnabled() {
  return process.env.SELEN_TRAINER_KIT_SEND_ENABLED === "true" && Boolean(process.env.RESEND_API_KEY?.trim());
}

type Payload = {
  from: string; to: string; subject: string; text: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
};
type Provider = (message: Payload, options: { idempotencyKey: string }) => Promise<{ data: { id: string } | null; error: unknown }>;

export async function tryCurrentTrainerKitEmail(sessionId: string, scope: string[], trainerId: string, provider?: Provider) {
  if (!trainerKitSendingEnabled() || !scope.length || !trainerId) return "skipped";
  const apiKey = process.env.RESEND_API_KEY!.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim() || process.env.SELEN_EMAIL_FROM?.trim() ||
    "Selen Editions <hello@selen-editions.fr>";
  const admin = createSupabaseAdminClient();
  let hasRead = false;
  return dispatchApprovedTrainerKit({
    clock: Date.now,
    readCurrent: async () => {
      // The second read is after the reservation and immediately before sending.
      const currentScope = hasRead ? await getDailyOrganisationIdsForAgent(LIL_OWNER_EMAIL) : scope;
      hasRead = true;
      return readCurrentTrainerKitReview(sessionId,scope.filter((id) => currentScope.includes(id)),trainerId);
    },
    readApprovedKey: async () => {
      const row = await admin.from("daily_trainer_kit_recipient_approvals").select("approval_key").eq("session_id",sessionId).eq("trainer_id",trainerId).eq("active",true).maybeSingle();
      if (row.error) throw new Error("Accord indisponible.");
      return row.data?.approval_key ?? null;
    },
    notificationsPaused: async (organisationId) => {
      const result = await getClientNotificationSilence(admin,{organisationId});
      return !result.organisation || result.paused;
    },
    reserve: async (review) => {
      const result = await admin.rpc("reserve_daily_trainer_kit_recipient",{
        p_session_id:sessionId,p_organisation_id:review.organisationId,
        p_approval_key:review.key,p_updated_at:review.sessionUpdatedAt,p_trainer_id:trainerId,p_archive_sha:review.archiveSha,
      });
      if (result.error) throw new Error("Réservation indisponible.");
      return result.data;
    },
    finish: async (token,state,providerId) => {
      const result = await admin.rpc("finish_daily_trainer_kit_recipient",{p_session_id:sessionId,p_token:token,p_state:state,p_provider_id:providerId ?? null});
      if (result.error || result.data !== true) throw new Error("État de livraison non confirmé.");
    },
    transport: async (message) => {
      const payload = {
        from, to: message.to, subject: message.subject, text: message.text,
        attachments: [{ filename:message.attachment.filename, content:Buffer.from(message.attachment.content),
          contentType:"application/zip" }],
      };
      const options = { idempotencyKey:message.idempotencyKey };
      // The only SDK call. If its result is unknown, the persistent reservation
      // remains non-retryable even after the provider's idempotency window.
      const result = await (provider ? provider(payload,options) : new Resend(apiKey).emails.send(payload,options));
      if (result.error || !result.data?.id || !/^[A-Za-z0-9_-]{1,128}$/.test(result.data.id))
        throw new Error("État fournisseur non confirmé.");
      return result.data.id;
    },
  });
}
