import { randomBytes, createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireSupportAgent } from "@/app/agent/api/support/_utils";
import { getVitrineBaseUrl } from "@/lib/vitrineLinks";
import { isDailyOrganisationInAgentScope } from "@/lib/server/dailyOrganisationScope";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer" };
const reply = (data: Record<string, unknown>, status = 200) => NextResponse.json(data, { status, headers });

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({ error:"Origine refusée." },403);
  const auth = await requireSupportAgent();
  if (!auth.ok) return reply({ error:auth.error }, auth.status);
  const body = await request.json().catch(() => null);
  const session = body?.sessionId, slot = body?.slotId, enrolment = body?.enrolmentId;
  if (![session,slot,enrolment].every(x=>typeof x==="string" && uuid.test(x))) return reply({error:"Périmètre invalide."},400);
  if (!auth.userId) return reply({error:"Accès refusé."},403);

  const admin=createSupabaseAdminClient();
  const {data: sessionRow,error: sessionError}=await admin.from("daily_sessions").select("organisation_id").eq("id",session).maybeSingle();
  if (sessionError) return reply({error:"Session indisponible."},503);
  const organisation=sessionRow?.organisation_id;
  if (!organisation || !await isDailyOrganisationInAgentScope(auth.email, organisation)) {
    return reply({error:"Accès refusé."},403);
  }
  const {data:entry,error}=await admin.from("daily_session_enrolments").select("learner_id,daily_learners(email)")
     .eq("organisation_id",organisation).eq("session_id",session).eq("id",enrolment).maybeSingle();
  if (error) return reply({error:"Inscription indisponible."},503);
  const learner = Array.isArray(entry?.daily_learners) ? entry?.daily_learners[0] : entry?.daily_learners;
  const learnerId=entry?.learner_id, email=String(learner?.email??"").trim().toLowerCase();
  if (!learnerId || !email) return reply({error:"Inscription ou adresse indisponible."},409);

  let base: URL;
  try { base=new URL(getVitrineBaseUrl()); } catch { return reply({error:"Adresse de signature indisponible."},503); }
  if (base.protocol!=="https:") return reply({error:"Adresse de signature indisponible."},503);
  const token=randomBytes(32).toString("base64url");
  const {data,error:issueError}=await admin.rpc("issue_first_late_attendance_grant",{
    p_organisation:organisation,p_session:session,p_slot:slot,p_enrolment:enrolment,p_learner:learnerId,
    p_contact_email:email,p_agent:auth.userId,p_token_hash:createHash("sha256").update(token).digest("hex"),
  });
  if (issueError) return reply({error:"Création du lien indisponible."},503);
  if (!data) return reply({error:"Le créneau ou l’inscription ne permet pas une première régularisation."},409);
  return reply({url:new URL(`/daily/emargement-rattrapage/${token}`,base).href,email});
}
