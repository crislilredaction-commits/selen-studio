import { timingSafeEqual } from "node:crypto";
import { LIL_OWNER_EMAIL } from "@/lib/ownerLil";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { trainerKitSendingEnabled, tryCurrentTrainerKitEmail } from "@/lib/server/dailyTrainerKitEmail";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function reply(body: Record<string,unknown>, status = 200) {
  return Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
}

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return reply({error:"Non autorisé."},401);
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  if (a.length !== b.length || !timingSafeEqual(a,b)) return reply({error:"Non autorisé."},401);
  if (!trainerKitSendingEnabled()) return reply({enabled:false});
  const counts = {checked:0,accepted:0,skipped:0,uncertain:0,failed:0};
  try {
    const scope = await getDailyOrganisationIdsForAgent(LIL_OWNER_EMAIL);
    if (!scope.length) return reply(counts);
    const jobs = await createSupabaseAdminClient().rpc("list_due_daily_trainer_kit_recipient_jobs",{p_organisation_ids:scope});
    if (jobs.error) return reply({error:"Livraison indisponible."},503);
    for (const job of (jobs.data ?? []) as Array<{session_id:string;organisation_id:string;trainer_id:string}>) {
      if (!scope.includes(job.organisation_id)) continue;
      counts.checked++;
      try { counts[await tryCurrentTrainerKitEmail(job.session_id,[job.organisation_id],job.trainer_id)]++; }
      catch { counts.failed++; }
    }
    return reply(counts,counts.failed ? 503 : 200);
  } catch {
    return reply({error:"Livraison indisponible."},503);
  }
}
