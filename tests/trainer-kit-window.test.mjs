import assert from "node:assert/strict";
import test from "node:test";
import { trainerKitDeliveryWindow, trainerKitWindowState } from "../src/lib/daily/trainerEmergencyDeliveryWindow.ts";
const plan = (startDate, createdAt, start="09:00") => trainerKitDeliveryWindow({
  startDate,createdAt,scheduleBlocks:start?[{date:startDate,start}]:[],
});
test("Paris : J−3 à l’heure locale traverse correctement les 71h/73h de changement d’heure",()=>{
  for (const [day,hours] of [["2026-03-30",71],["2026-10-26",73]]) {
    const window=plan(day,"2026-01-01T10:00:00Z");
    assert.equal((window.cutoff-window.earliest)/3_600_000,hours);
    assert.equal(trainerKitWindowState(window,window.earliest-1),"waiting");
    assert.equal(trainerKitWindowState(window,window.earliest),"ready");
    assert.equal(trainerKitWindowState(window,window.cutoff),"closed");
  }
});
test("création tardive : immédiate avant début identifié, fermée après début ou faute d’heure réelle",()=>{
  const created="2026-12-04T07:15:00Z";
  const window=plan("2026-12-04",created);
  assert.equal(window.earliest,Date.parse(created));
  assert.equal(window.cutoff,Date.parse("2026-12-04T08:00:00Z"));
  assert.equal(plan("2026-12-04","2026-12-04T08:00:00Z"),null);
  assert.equal(plan("2026-12-04",created,null),null);
  assert.equal(plan("2026-02-31",created),null);
  assert.equal(plan("2026-12-04","2026-12-01T20:00:00"),null);
});
