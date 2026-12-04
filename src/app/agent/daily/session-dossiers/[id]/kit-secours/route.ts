import { materialiseDailyTrainerKit } from "@/lib/server/dailyTrainerKitMaterialisation";
import { requireSupportAgent } from "@/app/agent/api/support/_utils";
import { isOwnerLil } from "@/lib/ownerLil";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function fail(message: string, status: number) {
  return new Response(message, { status, headers: privateHeaders });
}

/** Internal preview only. The existing session-dossier seed makes it available
 * immediately after session creation without an extra notification or write. */
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return handleKit(request, context, false);
}

export async function POST(request: Request, context: Context) {
  // Native same-origin Studio form only. Never accept bytes or a target from the browser.
  if (!request.headers.get("origin") || request.headers.get("origin") !== new URL(request.url).origin)
    return fail("Origine refusée.", 403);
  return handleKit(request, context, true);
}

async function handleKit(request: Request, { params }: Context, freeze: boolean) {
  const auth = await requireSupportAgent();
  if (!auth.ok || !isOwnerLil(auth.email)) return fail("Accès refusé.", 403);
  const { id } = await params;
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return fail("Session introuvable.", 404);
  const organisationIds = await getDailyOrganisationIdsForAgent(auth.email);
  if (!organisationIds.length) return fail("Session introuvable.", 404);
  return materialiseDailyTrainerKit({
    id, organisationIds, format: new URL(request.url).searchParams.get("format"), freeze,
  });
}
