import { trainerKitSendingEnabled, tryCurrentTrainerKitEmail } from "@/lib/server/dailyTrainerKitEmail";
import { requireSupportAgent } from "@/app/agent/api/support/_utils";
import { trainerKitWindowState } from "@/lib/daily/trainerEmergencyDeliveryWindow";
import { isOwnerLil } from "@/lib/ownerLil";
import { getDailyOrganisationIdsForAgent } from "@/lib/server/dailyOrganisationScope";
import { readCurrentTrainerKitReviews } from "@/lib/server/dailyTrainerKitApproval";
import { createSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{id:string}> };
const privateHeaders = {
  "Cache-Control":"private, no-store, max-age=0",
  "Content-Security-Policy":"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer",
};
function reply(body: string, status = 200, html = false) {
  // The approval page submits a same-origin form. A no-referrer document
  // makes its form POST serialize Origin as null under Fetch.
  const referrerPolicy = html ? "strict-origin" : privateHeaders["Referrer-Policy"];
  return new Response(body, {status, headers: {...privateHeaders, "Referrer-Policy": referrerPolicy, "Content-Type":html ? "text/html; charset=utf-8":"text/plain; charset=utf-8"}});
}
const esc = (x:string) => x.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");

export async function GET(request: Request, context: Context) {
  return handle(request, context, false);
}
export async function POST(request: Request, context: Context) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply("Origine refusée.", 403);
  return handle(request, context, true);
}

async function handle(request: Request, {params}: Context, approve: boolean) {
  const auth = await requireSupportAgent();
  if (!auth.ok || !auth.userId || !isOwnerLil(auth.email)) return reply("Accès refusé.", 403);
  try {
    const {id} = await params;
    const scope = await getDailyOrganisationIdsForAgent(auth.email);
    const set = await readCurrentTrainerKitReviews(id,scope);
    if (!set) return reply("Aucune version actuelle à approuver. Préparez le brouillon depuis la fiche Studio.",409);
    const state = trainerKitWindowState(set.window,Date.now());
    if (state === "closed") return reply("La formation est commencée ou l’heure du début ne peut plus être garantie.",409);
    const { reviews, blocked, unprepared } = set;
    const review = reviews[0];
    if (approve) {
      // Only a small browser form containing the key of the exact reviewed version is accepted.
      if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return reply("Format refusé.",415);
      const reader = request.body?.getReader();
      if (!reader) return reply("Demande invalide.",400);
      const decoder = new TextDecoder();
      let text = "", size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 120) {
          await reader.cancel();
          return reply("Demande invalide.",400);
        }
        text += decoder.decode(part.value, {stream:true});
      }
      const key = new URLSearchParams(text + decoder.decode()).get("approval");
      if (!review || unprepared.length || key !== set.groupKey)
        return reply("La liste, la version ou la fenêtre a changé. Préparez et relisez le brouillon.",409);
      const {data,error} = await createSupabaseAdminClient().rpc("approve_daily_trainer_kit_recipients", {
        p_session_id:id,p_organisation_id:review.organisationId,p_revision:review.revision,
        p_archive_sha:review.archiveSha,p_actor:auth.userId,p_earliest:new Date(set.window.earliest).toISOString(),
        p_cutoff:new Date(set.window.cutoff).toISOString(),p_updated_at:review.sessionUpdatedAt,
        p_entries:reviews.map((r)=>({trainer_id:r.trainerId,user_id:r.userId,email_hash:r.dedupeEmail,approval_key:r.key})),
      });
      if (error) return reply("Enregistrement indisponible.",503);
      if (!data) return reply("La session ou la version a changé. Relisez le brouillon.",409);
      if (state !== "ready" || !trainerKitSendingEnabled())
        return reply("Accord enregistré pour cette liste et ces versions exactes. Aucun e-mail n’a été envoyé par cette action.");
      const totals = {accepted:0,skipped:0,uncertain:0,failed:0};
      // Bound the inline path. The cron will consider any remaining approved recipients independently.
      for (const r of reviews.slice(0,3)) {
        try {
          totals[await tryCurrentTrainerKitEmail(id,[r.organisationId],r.trainerId)]++;
        } catch { totals.failed++; }
      }
      const remaining = Math.max(0,reviews.length-3);
      return reply(`Accord enregistré. Le service d’e-mail a accepté ${totals.accepted} kit(s) pour envoi. ${totals.uncertain + totals.failed} résultat(s) à vérifier sans relance automatique.` +
        (remaining ? ` ${remaining} formateur(s) restent à traiter lors d’un prochain passage du worker s’il est actif.` : ""));
    }
    const query = new URL(request.url).searchParams;
    const file = reviews.find((r)=>query.get("piece")===r.key);
    if (file) {
      return new Response(Uint8Array.from(file.attachment).buffer, {
        headers:{...privateHeaders,"Content-Type":"application/zip", "Content-Disposition":`attachment; filename="${file.filename}"`},
      });
    }
    const dateTime = new Intl.DateTimeFormat("fr-FR", {timeZone:"Europe/Paris",dateStyle:"full",timeStyle:"short"});
    const format = (n:number) => esc(dateTime.format(n));
    return reply(`<!doctype html><html lang="fr"><meta charset="utf-8"><title>Accord sur le kit formateur</title>
      <main><h1>Vérifier les e-mails du kit formateur</h1>
      <p>Un e-mail par formateur vérifié, sans adresse en copie.</p>
      ${reviews.map((r)=>`<section><p>À : ${esc(r.to)}</p><p>Objet : ${esc(r.subject)}</p><pre>${esc(r.body)}</pre>
        <p>Pièce jointe : <a href="?piece=${r.key}">${esc(r.filename)}</a></p>
        <p>Empreinte de la pièce : <code>${r.attachmentSha}</code></p></section>`).join("")}
      ${blocked.length ? `<h2>Aucun envoi aux formateurs non vérifiés</h2><ul>${blocked.map((r)=>`<li>${esc(r.name)}</li>`).join("")}</ul>` : ""}
      ${unprepared.length ? `<p>Repréparer le brouillon pour inclure ces versions : ${unprepared.map(esc).join(", ")}.</p>` : ""}
      <p>Éligible à partir du ${format(set.window.earliest)}, après ton accord, et strictement avant le ${format(set.window.cutoff)} (heure de Paris).</p>
      ${set.window.reliableTime ? "" : "<p>Sans horaire fiable, le jour de début est exclu par prudence.</p>"}
      <p>${trainerKitSendingEnabled()
        ? "Ton accord autorise ces e-mails et leurs pièces. Si le kit est déjà dû, les premiers envois peuvent commencer immédiatement."
        : "L’envoi est actuellement désactivé. Ton accord autorise uniquement les e-mails relus si l’envoi est activé dans la fenêtre. Il ne déclenche aucun e-mail maintenant."}</p>
      ${reviews.length && !unprepared.length
        ? `<form method="post"><input type="hidden" name="approval" value="${set.groupKey}"><button type="submit">Approuver ces e-mails individuels et leurs pièces jointes</button></form>`
        : "<p>Aucune liste à approuver dans cette version.</p>"}
      </main></html>`,200,true);
  } catch {
    return reply("Vérification indisponible. Vérifiez l’état avant toute nouvelle tentative.",503);
  }
}
