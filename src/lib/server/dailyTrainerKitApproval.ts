import { createHash } from "node:crypto";
import PizZip from "pizzip";
import { normaliseKitRecipient } from "@/lib/daily/trainerEmergencyDeliveryDraft";
import { trainerKitDeliveryWindow } from "@/lib/daily/trainerEmergencyDeliveryWindow";
import { materialiseDailyTrainerKit } from "@/lib/server/dailyTrainerKitMaterialisation";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const hex = /^[0-9a-f]{64}$/;
type Manifest = {
  sessionId:string; trainerId:string; userId:string; name:string; to:string; subject:string; body:string;
  attachment:{filename:string;size:number;sha256:string}; fingerprint:string;
};
function readManifests(container:PizZip) {
  const x = JSON.parse(container.file("destinataires.json")?.asText() ?? "null");
  const manifests = Array.isArray(x?.versions) ? x.versions as Manifest[] : [];
  const blocked = Array.isArray(x?.blocked) ? x.blocked as {trainerId:string;name:string}[] : [];
  return {manifests,blocked};
}

export async function readCurrentTrainerKitReviews(id: string, scope: string[]) {
  if (!scope.length || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return null;
  const admin = createSupabaseAdminClient();
  const result = await admin.from("daily_sessions")
    .select("id,organisation_id,status,start_date,created_at,updated_at,schedule_blocks")
    .eq("id", id).in("organisation_id", scope).maybeSingle();
  if (result.error) throw new Error("Session indisponible.");
  const session = result.data;
  if (!session || !scope.includes(session.organisation_id) ||
      !["draft", "ready"].includes(session.status) || !session.updated_at) return null;
  const window = trainerKitDeliveryWindow({
    startDate: session.start_date, createdAt: session.created_at, scheduleBlocks: session.schedule_blocks,
  });
  if (!window) return null;
  const fresh = await materialiseDailyTrainerKit({
    id, organisationIds:[session.organisation_id],format:"controle",freeze:false,
  });
  if (fresh.status >= 500) throw new Error("Vérification des destinataires indisponible.");
  if (!fresh.ok) return null;
  const live = readManifests(new PizZip(new Uint8Array(await fresh.arrayBuffer())));
  const draft = await admin.from("daily_trainer_kit_drafts").select("revision,fingerprint,archive_base64")
    .eq("session_id",id).maybeSingle();
  if (draft.error) throw new Error("Version indisponible.");
  const archive = Buffer.from(draft.data?.archive_base64 ?? "", "base64");
  const archiveSha = sha256(archive);
  const container = archive.length && draft.data?.fingerprint === archiveSha ? new PizZip(archive) : null;
  const frozen = container ? readManifests(container).manifests : [];
  const reviews = live.manifests.flatMap((m) => {
    const saved = frozen.find((old) => old.trainerId === m.trainerId && old.userId === m.userId &&
      old.fingerprint === m.fingerprint && JSON.stringify(old) === JSON.stringify(m));
    if (!saved) return [];
    const {subject,body,trainerId,userId} = m;
    const to = normaliseKitRecipient(m.to);
    const attachmentSha = m.attachment?.sha256;
    const filename = m.attachment?.filename;
    if (!to || m.sessionId !== id || !hex.test(m.fingerprint) || !hex.test(attachmentSha) ||
        typeof subject !== "string" || typeof body !== "string" ||
        typeof filename !== "string" || !/^Kit_secours_[\w-]+\.zip$/.test(filename)) return [];
    const attachment = container?.file(filename)?.asUint8Array();
    if (!attachment || attachment.byteLength !== m.attachment.size || sha256(attachment) !== attachmentSha) return [];
    const key = sha256(JSON.stringify([
      "trainer-kit-email-v2",id,session.organisation_id,trainerId,userId,m.fingerprint,window,
    ]));
    return [{
      sessionId:id,organisationId:session.organisation_id as string,sessionUpdatedAt:session.updated_at as string,
      key,archiveSha,draftSha:m.fingerprint,revision:Number(draft.data?.revision),window,trainerId,userId,
      dedupeEmail:sha256(to), to,subject,body,filename,attachmentSha,attachment,
    }];
  });
  const unprepared = live.manifests.filter((m) => !reviews.some((r) => r.trainerId === m.trainerId)).map((m) => m.name);
  const groupKey = sha256(JSON.stringify([id,session.updated_at,archiveSha,reviews.map((r)=>r.key),live.blocked,unprepared]));
  return {reviews,blocked:live.blocked,unprepared,groupKey,window};
}

export async function readCurrentTrainerKitReview(id:string,scope:string[],trainerId?:string) {
  const set = await readCurrentTrainerKitReviews(id,scope);
  return trainerId ? set?.reviews.find((r)=>r.trainerId===trainerId) ?? null : set?.reviews[0] ?? null;
}
