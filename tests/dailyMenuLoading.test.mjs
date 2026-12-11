import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { DAILY_STUDIO_NAV_GROUPS } from "../src/lib/daily/dailyStudioNavigation.mjs";
const daily = new URL("../src/app/agent/daily/", import.meta.url);
const file = name => readFile(new URL(name, daily), "utf8");

test("le segment Daily a un état de chargement accessible et des liens directs", async () => {
  const fallback = await file("loading.tsx");
  const status = await file("DailyDashboardStatus.tsx");
  assert.match(fallback, /export default function Loading\(\)/);
  assert.match(fallback, /<DailyDashboardStatus\s*\/>/);
  assert.match(status, /role="status"/);
  for (const label of ["Sessions", "Organismes", "Candidatures"]) {
    const href = DAILY_STUDIO_NAV_GROUPS.find(group => group.label === label)?.links[0]?.href;
    assert.ok(href?.startsWith("/agent/daily/"), label);
    assert.ok(status.includes(`href="${href}"`), href);
    await access(new URL(`${href.slice("/agent/daily/".length)}/page.tsx`, daily));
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
