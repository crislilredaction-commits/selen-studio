import assert from "node:assert/strict";
import test from "node:test";
import PizZip from "pizzip";
import { createTrainingDossierZip, emptyForm } from "../src/lib/daily/trainerEmergencyKit.ts";

const marker = "KIT DE SECOURS - DOCUMENT NON VALIDE A VERIFIER";
const base = { ...emptyForm(), formationTitre: "Initiation fictive" };
const pdfs = (bytes) => Object.entries(new PizZip(bytes).files).filter(([name]) => name.endsWith(".pdf"));
const text = (raw) => Buffer.from(raw.asUint8Array()).toString("latin1");

test("un dossier incomplet sans inscrit produit les sept PDF vierges provisoires", () => {
  const files = pdfs(createTrainingDossierZip(base, { emergency: true }));
  assert.equal(files.length, 7);
  for (const [name, raw] of files) {
    assert.match(name, /^02_Vierge\//);
    const data = text(raw);
    assert.ok(data.startsWith("%PDF"));
    assert.ok(data.includes(marker), name);
    const pages = [...data.matchAll(/\/Type \/Page\b/g)].length;
    assert.equal(data.split(marker).length - 1, pages, name);
  }
});

test("la copie préremplie et la copie vierge ne mélangent pas les identités", () => {
  const files = pdfs(createTrainingDossierZip({
    ...base, beneficiaires: "Apprenante Fictive\n  \nApprenant Exemple", clientNom: "Client ConfidentialTest",
  }, { emergency: true }));
  assert.equal(files.filter(([name]) => name.startsWith("01_Inscrits/")).length, 7);
  assert.equal(files.filter(([name]) => name.startsWith("02_Vierge/")).length, 7);
  const filled = files.find(([name]) => name.startsWith("01_Inscrits/04_"));
  const blank = files.find(([name]) => name.startsWith("02_Vierge/04_"));
  assert.ok(filled && blank);
  assert.match(text(filled[1]), /Apprenante Fictive/);
  assert.match(text(filled[1]), /Apprenant Exemple/);
  for (const [name, raw] of files.filter(([name]) => name.startsWith("02_Vierge/"))) {
    assert.doesNotMatch(text(raw), /Apprenante Fictive|Apprenant Exemple|ConfidentialTest/, name);
  }
});

test("le mode officiel conserve ses sept noms de fichiers et ne porte pas la mention de secours", () => {
  const files = pdfs(createTrainingDossierZip(base));
  assert.deepEqual(files.map(([name]) => name), [
    "01_Programme_Inscription_Positionnement.pdf",
    "02_Convention_Formation_et_Reglement_Interieur.pdf",
    "03_Convocations_Livret_Accueil_Reglement_Interieur.pdf",
    "04_Feuille_Emargement_et_Remise_Supports.pdf",
    "05_Questionnaire_Satisfaction.pdf",
    "06_Fiche_Suivi_Pedagogique.pdf",
    "07_Procedure_Utilisation_Dossier.pdf",
  ]);
  assert.ok(files.every(([, raw]) => !text(raw).includes(marker)));
});

test("retient les inscriptions enregistrées de la session, y compris les manuelles en attente", async () => {
  const { getEmergencyKitLearnerNames, eligibleEmergencyKitSession } = await import("../src/lib/daily/trainerEmergencyKitSession.ts");
  const learner = (id, organisation_id, first_name) => ({ id, organisation_id, first_name });
  const row = (id, organisation_id, session_id, status, daily_learners) => ({ learner_id: id, organisation_id, session_id, status, daily_learners });
  const rows = [
    row("1","a","s","confirmed",learner("1","a","Fictive")),
    row("1","a","s","confirmed",learner("1","a","Fictive")),
    row("2","a","s","pending",learner("2","a","Inscription manuelle")),
    row("3","a","s","confirmed",learner("3","b","Autre organisme")),
    row("4","a","ailleurs","confirmed",learner("4","a","Autre session")),
    row("5","a","s","completed",[learner("5","a","Exemple")]),
    row("6","a","s","cancelled",learner("6","a","Désistement")),
    row("7","a","s","invited",learner("7","a","Invitation seule")),
  ];
  assert.equal(getEmergencyKitLearnerNames(rows, "a", "s"), "Fictive\nInscription manuelle\nExemple");
  assert.equal(getEmergencyKitLearnerNames(rows.slice(3, 5), "a", "s"), "");
  assert.equal(eligibleEmergencyKitSession("draft"), true);
  assert.equal(eligibleEmergencyKitSession("cancelled"), false);
  assert.equal(eligibleEmergencyKitSession("archived"), false);
});
