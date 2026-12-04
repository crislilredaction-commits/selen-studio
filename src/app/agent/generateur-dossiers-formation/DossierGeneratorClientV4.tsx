"use client";

import { useState } from "react";
import { Download, FileArchive, RotateCcw } from "lucide-react";
import { createTrainingDossierZip, emptyForm, safe, type FormState } from "@/lib/daily/trainerEmergencyKit";

function Field({ label, value, onChange, type = "text", placeholder }: { label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string }) {
  return <label className="block"><span className="text-sm text-stone-400">{label}</span><input value={value} onChange={(e) => onChange(e.target.value)} type={type} placeholder={placeholder} className="mt-2 w-full rounded-xl border border-stone-700 bg-stone-800 px-4 py-3 text-stone-100 outline-none focus:border-amber-400/70" /></label>;
}

function Area({ label, value, onChange, rows = 5, placeholder }: { label: string; value: string; onChange: (value: string) => void; rows?: number; placeholder?: string }) {
  return <label className="block"><span className="text-sm text-stone-400">{label}</span><textarea value={value} onChange={(e) => onChange(e.target.value)} rows={rows} placeholder={placeholder} className="mt-2 w-full resize-y rounded-xl border border-stone-700 bg-stone-800 px-4 py-3 text-stone-100 outline-none focus:border-amber-400/70" /></label>;
}

function Card({ title: cardTitle, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return <section className="rounded-3xl border border-stone-800 bg-stone-900/90 p-6"><h2 className="text-lg font-semibold text-stone-100">{cardTitle}</h2>{description ? <p className="mt-1 mb-5 text-sm text-stone-500">{description}</p> : <div className="mb-5" />}{children}</section>;
}

export default function DossierGeneratorClientV4() {
  const [f, setF] = useState<FormState>(emptyForm);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof FormState, value: string) => setF((current) => ({ ...current, [key]: value }));

  const generate = (emergency = false) => {
    if (!f.formationTitre.trim()) {
      window.alert("Renseigne au minimum l’intitulé de la formation.");
      return;
    }
    setBusy(true);
    try {
      const bytes = createTrainingDossierZip(f, { emergency });
      const blob = new Blob([Uint8Array.from(bytes).buffer], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${emergency ? "Kit_secours" : "Dossier"}_${safe(f.clientNom || f.organismeNom || "Client")}_${safe(f.formationTitre)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error(error);
      window.alert("Impossible de générer le dossier.");
    } finally {
      setBusy(false);
    }
  };

  return <div className="px-8 py-10"><div className="mx-auto max-w-5xl"><header className="mb-8"><div className="flex items-center gap-3"><div className="rounded-2xl border border-amber-300/20 bg-amber-300/10 p-3 text-amber-300"><FileArchive size={22} /></div><div><p className="text-xs uppercase tracking-[0.25em] text-amber-300/80">Selen Studio</p><h1 className="mt-1 text-3xl font-semibold text-stone-100">Générateur de dossier de formation</h1></div></div><p className="mt-4 max-w-3xl text-sm leading-6 text-stone-400">Outil temporaire pour les premiers clients Selen. Les données ne sont pas enregistrées en base : elles servent uniquement à produire les documents préremplis à envoyer manuellement par email.</p></header>
    <div className="space-y-6">
      <Card title="1. Organisme de formation"><div className="grid gap-4 md:grid-cols-2"><Field label="Nom / raison sociale" value={f.organismeNom} onChange={(v) => set("organismeNom", v)} /><Field label="Représentant" value={f.organismeRepresentant} onChange={(v) => set("organismeRepresentant", v)} /><Field label="SIRET" value={f.organismeSiret} onChange={(v) => set("organismeSiret", v)} /><Field label="NDA" value={f.organismeNda} onChange={(v) => set("organismeNda", v)} /><Field label="Région d’enregistrement du NDA" placeholder="Ex. Grand Est" value={f.organismeNdaRegion} onChange={(v) => set("organismeNdaRegion", v)} /><Field label="Date d’actualisation des documents" type="date" value={f.dateActualisation} onChange={(v) => set("dateActualisation", v)} /><Field label="Email" type="email" value={f.organismeEmail} onChange={(v) => set("organismeEmail", v)} /><Field label="Téléphone" value={f.organismeTelephone} onChange={(v) => set("organismeTelephone", v)} /></div><div className="mt-4"><Area label="Adresse complète" rows={3} value={f.organismeAdresse} onChange={(v) => set("organismeAdresse", v)} /></div></Card>
      <Card title="2. Client"><div className="grid gap-4 md:grid-cols-2"><Field label="Raison sociale" value={f.clientNom} onChange={(v) => set("clientNom", v)} /><Field label="Représentant" value={f.clientRepresentant} onChange={(v) => set("clientRepresentant", v)} /><Field label="SIRET" value={f.clientSiret} onChange={(v) => set("clientSiret", v)} /></div><div className="mt-4"><Area label="Adresse complète" rows={3} value={f.clientAdresse} onChange={(v) => set("clientAdresse", v)} /></div></Card>
      <Card title="3. Formation" description="Les champs de cette section alimentent notamment les informations attendues par les indicateurs 1 et 2 du référentiel Qualiopi."><div className="space-y-4"><Field label="Intitulé de la formation *" value={f.formationTitre} onChange={(v) => set("formationTitre", v)} /><div className="grid gap-4 md:grid-cols-2"><Field label="Public visé" value={f.formationPublic} onChange={(v) => set("formationPublic", v)} /><Field label="Prérequis" value={f.formationPrerequis} onChange={(v) => set("formationPrerequis", v)} /><Field label="Durée" placeholder="Ex. 14 heures / 2 jours" value={f.formationDuree} onChange={(v) => set("formationDuree", v)} /><Field label="Modalité pédagogique" placeholder="Présentiel, distanciel..." value={f.formationModalite} onChange={(v) => set("formationModalite", v)} /></div><Area label="Modalités d’accès / inscription" rows={3} value={f.formationModalitesAcces} onChange={(v) => set("formationModalitesAcces", v)} /><Area label="Délai d’accès" rows={2} value={f.formationDelaiAcces} onChange={(v) => set("formationDelaiAcces", v)} /><Area label="Objectifs" value={f.formationObjectifs} onChange={(v) => set("formationObjectifs", v)} /><Area label="Programme complet" rows={16} placeholder="Colle ici le programme complet validé..." value={f.formationProgramme} onChange={(v) => set("formationProgramme", v)} /><Area label="Méthodes et moyens pédagogiques" value={f.formationMethodes} onChange={(v) => set("formationMethodes", v)} /><Area label="Modalités d’évaluation des acquis" value={f.formationEvaluation} onChange={(v) => set("formationEvaluation", v)} /><Area label="Accessibilité / besoins spécifiques" value={f.formationAccessibilite} onChange={(v) => set("formationAccessibilite", v)} /><div className="rounded-2xl border border-stone-800 bg-stone-950/40 p-4"><p className="mb-4 text-sm font-medium text-stone-200">Indicateurs de résultats</p><div className="grid gap-4 md:grid-cols-3"><Field label="Taux de satisfaction" placeholder="Ex. 96 %" value={f.indicateurSatisfaction} onChange={(v) => set("indicateurSatisfaction", v)} /><Field label="Nombre d’apprenants" placeholder="Ex. 42" value={f.indicateurApprenants} onChange={(v) => set("indicateurApprenants", v)} /><Field label="Taux de réussite" placeholder="Ex. 92 %" value={f.indicateurReussite} onChange={(v) => set("indicateurReussite", v)} /></div><p className="mt-3 text-xs text-stone-500">Si un indicateur n’est pas renseigné, le programme affichera « En cours ».</p></div></div></Card>
      <Card title="4. Session"><div className="grid gap-4 md:grid-cols-2"><Field label="Date de début" type="date" value={f.dateDebut} onChange={(v) => set("dateDebut", v)} /><Field label="Date de fin" type="date" value={f.dateFin} onChange={(v) => set("dateFin", v)} /><Field label="Horaires" placeholder="9h00-12h30 / 13h30-17h00" value={f.horaires} onChange={(v) => set("horaires", v)} /><Field label="Formateur" value={f.formateur} onChange={(v) => set("formateur", v)} /><Field label="Lieu" value={f.lieu} onChange={(v) => set("lieu", v)} /><Field label="Tarif" value={f.tarif} onChange={(v) => set("tarif", v)} /></div></Card>
      <Card title="5. Bénéficiaires"><Area label="Un bénéficiaire par ligne" rows={7} placeholder={"Marie Dupont\nJean Martin"} value={f.beneficiaires} onChange={(v) => set("beneficiaires", v)} /></Card>
      <section className="rounded-3xl border border-amber-300/20 bg-amber-300/[0.06] p-6"><h2 className="font-semibold text-stone-100">Documents générés</h2><p className="mt-2 text-sm leading-6 text-stone-400">Programme + inscription/positionnement, convention avec règlement intérieur, convocation avec livret d’accueil et règlement intérieur, feuille d’émargement avec attestation de remise des supports, questionnaire de satisfaction, fiche de suivi pédagogique et procédure d’utilisation.</p><p className="mt-2 text-sm leading-6 text-stone-500">Le programme reprend désormais les modalités et délais d’accès, le tarif, les contacts et les indicateurs de résultats. Chaque page conserve le pied de page de l’organisme et sa date d’actualisation.</p></section>
      <div className="flex flex-col gap-3 pb-12 sm:flex-row"><button type="button" onClick={() => generate()} disabled={busy} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-amber-400 px-6 py-4 font-semibold text-black hover:bg-amber-300 disabled:opacity-60"><Download size={18} />{busy ? "Génération..." : "Générer et télécharger le dossier ZIP"}</button><button type="button" onClick={() => generate(true)} disabled={busy} className="flex items-center justify-center gap-2 rounded-2xl border border-amber-400/50 px-5 py-4 text-sm text-amber-200 disabled:opacity-60"><FileArchive size={18} />Générer le kit de secours</button><button type="button" onClick={() => window.confirm("Effacer toutes les informations saisies ?") && setF(emptyForm())} className="flex items-center justify-center gap-2 rounded-2xl border border-stone-700 bg-stone-900 px-5 py-4 text-sm text-stone-300 hover:bg-stone-800"><RotateCcw size={17} />Réinitialiser</button></div>
    </div></div></div>;
}
