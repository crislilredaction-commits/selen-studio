import { timingSafeEqual } from "node:crypto";
import { LIL_OWNER_EMAIL } from "@/lib/ownerLil";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { materialiseDailyTrainerKit } from "@/lib/server/dailyTrainerKitMaterialisation";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function respond(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return respond({ error: "Non autorisé." }, 401);
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual))
    return respond({ error: "Non autorisé." }, 401);
  if (process.env.SELEN_TRAINER_KIT_PREPARE_ENABLED !== "true") return respond({ enabled: false });

  // The job has no user credentials and must never expand beyond Lil's current Studio scope.
  const counts = { claimed: 0, prepared: 0, deferred: 0, failed: 0 };
  try {
    const scope = await getDailyOrganisationIdsForAgent(LIL_OWNER_EMAIL);
    if (!scope.length) return respond(counts);
    const admin = createSupabaseAdminClient();
    const result = await admin.rpc("claim_daily_trainer_kit_jobs", { p_organisation_ids: scope });
    if (result.error) return respond({ error: "Préparation privée indisponible." }, 503);
    const jobs = (result.data ?? []) as Array<{ session_id: string; organisation_id: string }>;
    counts.claimed = jobs.length;
    for (const job of jobs) {
      // Restrict each job to its own organisation; a revoked assignment fails closed.
      if (!scope.includes(job.organisation_id)) { counts.deferred++; continue; }
      try {
        const response = await materialiseDailyTrainerKit({
          id: job.session_id, organisationIds: [job.organisation_id], format: null,
          freeze: true, background: true,
        });
        if (response.status === 204) counts.prepared++;
        else if ([404, 409, 413].includes(response.status)) counts.deferred++;
        else counts.failed++;
      } catch {
        counts.failed++;
      }
    }
    return respond(counts, counts.failed ? 503 : 200);
  } catch {
    // No names, emails, ZIPs, UUIDs, or raw database messages leave this internal route.
    return respond({ error: "Préparation privée indisponible." }, 503);
  }
}
