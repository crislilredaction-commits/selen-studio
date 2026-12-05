import { createHash } from "node:crypto";
import PizZip from "pizzip";

export function normaliseKitRecipient(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) ? email : "";
}

export function createTrainerKitManifest(input: {
  sessionId: string;
  trainerId: string;
  recipient: string;
  training: string;
  kitName: string;
  kit: Uint8Array;
}) {
  const to = normaliseKitRecipient(input.recipient);
  if (!to) throw new Error("Destinataire du kit invalide.");
  if (!/^[\w-]+\.zip$/.test(input.kitName)) throw new Error("Nom de pièce jointe invalide.");
  const subject = "Kit de secours pour votre session de formation";
  const body = [
    "Bonjour,",
    "",
    "Vous trouverez ci-joint le kit de secours pour votre session « " + input.training.replace(/\s+/gu, " ").trim() + " ».",
    "Ce kit est provisoire. Utilisez la copie nominative si la liste des inscrits est correcte, sinon la copie vierge.",
    "La notice explique comment utiliser les documents en ligne ou sur papier. Les documents officiels de la session restent prioritaires.",
    "",
    "L’équipe Selen",
  ].join("\n");
  const attachment = { filename: input.kitName, sha256: createHash("sha256").update(input.kit).digest("hex"), size: input.kit.byteLength };
  const manifest = { version: 1, sessionId: input.sessionId, trainerId: input.trainerId, to, subject, body, attachment };
  const fingerprint = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  return { ...manifest, fingerprint };
}

type Manifest = ReturnType<typeof createTrainerKitManifest>;
export type KitTrainer = { trainerId: string; userId: string; email: string; name: string };
export function createMultiTrainerEmergencyDeliveryDraft(input: {
  sessionId: string; training: string; kitName: string; kit: Uint8Array;
  recipients: KitTrainer[]; blocked: { trainerId: string; name: string }[];
}) {
  const versions = input.recipients.map((recipient) => ({
    ...createTrainerKitManifest({...input, trainerId:recipient.trainerId,recipient:recipient.email}),
    userId:recipient.userId,
    name:recipient.name,
  }));
  const pack = new PizZip();
  const date = { date: new Date(2000,0,1,0,0,0) };
  pack.file("destinataires.json",JSON.stringify({versions,blocked:input.blocked},null,2),date);
  pack.file("BROUILLON-A-VALIDER.txt",[
    "BROUILLON INTERNE — AUCUN ENVOI. Validation explicite requise.",
    ...(!versions.length ? ["Aucun formateur vérifié : pièces disponibles uniquement pour contrôle interne."] : []),
    ...versions.flatMap((m) => ["Destinataire individuel : "+m.to,"Objet : "+m.subject,m.body,""]),
    ...input.blocked.map((m) => "Non vérifié, aucun envoi : "+m.name),
  ].join("\n"),date);
  // Compatibilité d'inspection interne pour la session à formateur unique.
  if (versions.length === 1) pack.file("version.json",JSON.stringify(versions[0],null,2),date);
  pack.file(input.kitName,input.kit,date);
  return pack.generate({type:"uint8array",compression:"DEFLATE"});
}
