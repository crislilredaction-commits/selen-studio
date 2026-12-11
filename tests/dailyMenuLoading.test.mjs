import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const daily = new URL("../src/app/agent/daily/", import.meta.url);
const file = name => readFile(new URL(name, daily), "utf8");

test("le segment Daily a un état de chargement accessible et des liens directs", async () => {
  const fallback = await file("loading.tsx");
  const status = await file("DailyDashboardStatus.tsx");
  assert.match(fallback, /export default function Loading\(\)/);
  assert.match(fallback, /<DailyDashboardStatus\s*\/>/);
  assert.match(status, /role="status"/);
  for (const route of ["sessions", "organisations", "candidatures"]) {
    assert.match(status, new RegExp(`href="/agent/daily/${route}"`));
  }
  assert.doesNotMatch(fallback + status, /from\(["']|createSupabase|requireSupportAgent|cookies\(/);
});

test("l'erreur du pilotage garde les raccourcis sans afficher des données non chargées", async () => {
  const page = await file("page.tsx");
  assert.match(page, /catch\s*\{\s*return <DailyDashboardStatus unavailable\s*\/\s*>/);
  assert.match(page, /if \(!auth\.ok\) return [^\n]*Accès refusé/);
  const component = await file("DailyDashboardStatus.tsx");
  assert.match(component, /role="alert"/);
  assert.match(component, /function DailyDashboardStatus/);
  assert.match(component, /<DailyQuickLinks\s*\/>/);
});
