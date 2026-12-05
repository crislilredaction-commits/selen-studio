import assert from "node:assert/strict";
import test from "node:test";
import { reviewDailySessionSchedule } from "../src/lib/daily/sessionScheduleReview.ts";

const day = "2026-10-14";
const block = (start,end,date=day) => ({ date,start,end });
const review = (scheduleBlocks,durationHours=7,endDate=day) => reviewDailySessionSchedule({startDate:day,endDate,scheduleBlocks,durationHours});

test("horaire le plus tôt et le plus tard conservés, pause exclue, même hors ordre", () => {
  assert.deepEqual(review([block("13:30:00","17:00:00"),block("09:00","12:30")]),{
    status:"ok",expectedSeconds:25200,scheduledSeconds:25200,continuousDays:[],mismatch:false,
  });
});
test("8 h contre 7 h, et deux créneaux contigus ne font pas une pause", () => {
  const bad = review([block("09:00","12:30"),block("12:30","17:00")]);
  assert.equal(bad.scheduledSeconds,28800);
  assert.equal(bad.mismatch,true);
  assert.deepEqual(bad.continuousDays,[day]);
  assert.equal(review([block("09:00","17:00")],8).status,"review");
});
test("plusieurs journées sans pause, écarts réels : 27 h contre 18 h", () => {
  const dates = [day,"2026-10-15","2026-10-16"];
  const bad = review(dates.map((date)=>block("09:00","18:00",date)),18,dates[2]);
  assert.equal(bad.scheduledSeconds,27*3600);
  assert.equal(bad.mismatch,true);
  assert.deepEqual(bad.continuousDays,dates);
});
test("pas de total trompeur pour chevauchement, jour impossible, hors dates ou heure vide", () => {
  for (const rows of [[block("09:00","14:00"),block("13:00","17:00")],[block("09:00","17:00","2026-02-31")],[block("09:00","17:00","2026-10-15")],[block(null,"17:00")],[block("13:00","12:00")]]) {
    assert.equal(review(rows).status,"invalid");
    assert.equal(review(rows).scheduledSeconds,null);
  }
  assert.equal(review([]).status,"missing");
  assert.equal(review([block("09:00","13:00")],null).status,"review");
  assert.equal(review([block("09:00","13:00")],"4.0").status,"ok");
});
