import { createHmac, timingSafeEqual } from "node:crypto";
import { requireLilOwner } from "@/app/agent/api/support/_utils";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{id:string}> };
const headers = {
  "Cache-Control":"private, no-store, max-age=0",
  "Content-Security-Policy":"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options":"nosniff",
  "X-Robots-Tag":"noindex, nofollow",
};
const sender = "hello@selen-editions.fr";
const uu = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const email = /^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/;
const esc = (x:string) => x.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");

function reply(body: string, status = 200, html = false) {
  return new Response(body, {status, headers: {...headers,
    // Preserve a non-null same-origin Origin on form POST, without leaking a path.
    "Referrer-Policy":html ? "strict-origin" : "no-referrer",
    "Content-Type":html ? "text/html; charset=utf-8":"text/plain; charset=utf-8"}});
}

function reviewAgain(id:string) {
  const list = `/agent/daily/session-dossiers/${encodeURIComponent(id)}/relances`;
  return reply(`<!doctype html><html lang="fr"><meta charset="utf-8"><title>Aperçu de relance indisponible</title><main>
    <h1>Cet aperçu n’est plus disponible</h1>
    <p>Il a expiré ou a changé. Aucun nouvel accord n’a été enregistré et aucun e-mail n’a été envoyé par cette action.</p>
    <p><a href="${list}">Revenir aux aperçus de la session</a></p>
  </main></html>`, 409, true);
}

async function smallForm(req:Request) {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 128) { await reader.cancel(); return null; }
      text += decoder.decode(part.value, {stream:true});
    }
    const form = new URLSearchParams(text + decoder.decode());
    const entries = Array.from(form.entries());
    return entries.length === 1 && entries[0][0] === "approval" && digest.test(entries[0][1]) ? entries[0][1] : null;
  } finally { reader.releaseLock(); }
}

export function GET(req:Request, ctx:Context) { return handle(req,ctx,false); }
export function POST(req:Request, ctx:Context) {
  if (req.headers.get("origin") !== new URL(req.url).origin) return Promise.resolve(reply("Origine refusée.",403));
  return handle(req,ctx,true);
}

async function handle(req:Request,ctx:Context,approve:boolean) {
  const key = process.env.SELEN_ATTENDANCE_REVIEW_SIGNING_KEY;
  if (process.env.SELEN_ATTENDANCE_STUDIO_REVIEW_ENABLED !== "true" || !key || key.length < 32)
    return reply("La validation des relances n’est pas activée.",404);
  try {
    const auth = await requireLilOwner();
    if (!auth.ok || !auth.userId || !uu.test(auth.userId)) return reply("Accès refusé.",403);
    const {id} = await ctx.params;
    const revision = new URL(req.url).searchParams.get("revision") ?? "";
    if (!uu.test(id) || !uu.test(revision)) return reply("Aperçu introuvable.",404);
    const posted = approve ? await smallForm(req) : null;
    if (approve && !posted) return reply("Demande invalide.",400);
    const scope = await getDailyOrganisationIdsForAgent(auth.email);
    if (!scope.length) return reply("Aperçu introuvable.",404);
    const db = createSupabaseAdminClient();
    const {data:x,error} = await db.from("daily_attendance_reminder_review_previews")
      .select("id,organisation_id,session_id,slot_id,recipient_role,recipient_id,digest,from_email,to_email,subject,display_text,expires_at")
      .eq("id",revision).eq("session_id",id).in("organisation_id",scope).maybeSingle();
    if (error) return reply("Aperçu indisponible.",503);
    if (!x || x.id !== revision || x.session_id !== id || !scope.includes(x.organisation_id) ||
      !uu.test(x.slot_id) || !uu.test(x.recipient_id) || !digest.test(x.digest) ||
      !["learner","trainer"].includes(x.recipient_role) || ![sender,"Selen Editions <"+sender+">"].includes(x.from_email) ||
      !email.test(x.to_email) || typeof x.subject!=="string" || typeof x.display_text!=="string" ||
      /https?:|\/daily\/portail\//i.test(x.display_text) || /[\r\n]/.test(x.subject) ||
      !(Date.parse(x.expires_at)>Date.now()))
      return reviewAgain(id);
    const proof = createHmac("sha256",key).update(JSON.stringify([
      "studio-attendance-review-v1",auth.userId,x.id,x.organisation_id,x.session_id,x.slot_id,x.recipient_role,
      x.recipient_id,x.digest,x.from_email,x.to_email,x.subject,x.display_text,x.expires_at,
    ])).digest("hex");
    if (approve) {
      if (!posted || !timingSafeEqual(Buffer.from(proof,"hex"),Buffer.from(posted,"hex")))
        return reviewAgain(id);
      const recorded = await db.rpc("record_daily_attendance_reminder_approval",{
        p_org:x.organisation_id,p_session:x.session_id,p_slot:x.slot_id,p_role:x.recipient_role,
        p_recipient:x.recipient_id,p_digest:x.digest,p_actor:auth.userId,
      });
      if (recorded.error) return reply("Impossible d’enregistrer l’accord.",503);
      if (recorded.data!==true) return reply("Cet accord n’a pas été enregistré ou existe déjà. Aucun e-mail envoyé.",409);
      return reply("Accord enregistré pour ce message et ce destinataire. Aucun e-mail envoyé par cette action.");
    }
    const space = x.recipient_role === "trainer" ? "espace formateur" : "espace apprenant";
    return reply(`<!doctype html><html lang="fr"><meta charset="utf-8"><title>Accord sur une relance d’émargement</title><main>
      <h1>Vérifier la relance d’émargement</h1>
      <p>De : ${esc(x.from_email)}</p><p>À : ${esc(x.to_email)}</p><p>Objet : ${esc(x.subject)}</p>
      <pre>${esc(x.display_text)}</pre><p>Le message contient un lien personnel vers l’${space}. Son adresse est masquée ici.</p>
      <form method="post"><input type="hidden" name="approval" value="${proof}"><button type="submit">Approuver cet e-mail</button></form>
      <p>Cette action enregistre l’accord sans envoyer de message.</p></main></html>`,200,true);
  } catch { return reply("Vérification indisponible.",503); }
}
