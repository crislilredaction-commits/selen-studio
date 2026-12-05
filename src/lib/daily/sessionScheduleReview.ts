type ReviewInput = {
  startDate: string | null;
  endDate: string | null;
  scheduleBlocks: unknown;
  durationHours: unknown;
};

const dateIsValid = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

function seconds(value: unknown): number | null {
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return null;
  const [h, m, s = 0] = value.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}

export function reviewDailySessionSchedule({ startDate, endDate, scheduleBlocks, durationHours }: ReviewInput) {
  const hours = typeof durationHours === "number" || (typeof durationHours === "string" && /^\d+(?:\.\d+)?$/.test(durationHours.trim()))
    ? Number(durationHours) : NaN;
  const expectedSeconds = Number.isFinite(hours) && hours > 0 ? Math.round(hours * 3600) : null;
  const result = (status: "missing" | "invalid" | "review" | "ok", scheduledSeconds: number | null, continuousDays: string[] = []) => ({
    status, expectedSeconds, scheduledSeconds, continuousDays,
    mismatch: scheduledSeconds !== null && expectedSeconds !== null && Math.abs(scheduledSeconds - expectedSeconds) >= 60,
  });
  if (scheduleBlocks == null || (Array.isArray(scheduleBlocks) && !scheduleBlocks.length)) return result("missing", null);
  if (!Array.isArray(scheduleBlocks) || !dateIsValid(startDate) || !dateIsValid(endDate) || endDate < startDate) return result("invalid", null);
  const byDay = new Map<string, { start: number; end: number }[]>();
  for (const block of scheduleBlocks) {
    if (!block || typeof block !== "object" || !dateIsValid(block.date) || block.date < startDate || block.date > endDate) return result("invalid", null);
    const start = seconds(block.start);
    const end = seconds(block.end);
    if (start === null || end === null || start >= end) return result("invalid", null);
    const rows = byDay.get(block.date) ?? [];
    rows.push({ start, end });
    byDay.set(block.date, rows);
  }
  let scheduledSeconds = 0;
  const continuousDays: string[] = [];
  for (const date of [...byDay.keys()].sort()) {
    const rows = byDay.get(date)!.sort((a, b) => a.start - b.start);
    let spanStart = rows[0].start;
    let lastEnd = rows[0].start;
    for (const row of rows) {
      if (row.start < lastEnd) return result("invalid", null);
      if (row.start > lastEnd) spanStart = row.start;
      scheduledSeconds += row.end - row.start;
      lastEnd = row.end;
      // Surface a continuous morning-to-afternoon span for review, not an assumed break.
      if (spanStart < 12 * 3600 && lastEnd > 14 * 3600 && !continuousDays.includes(date)) continuousDays.push(date);
    }
  }
  const review = result("ok", scheduledSeconds, continuousDays);
  return review.mismatch || continuousDays.length || expectedSeconds === null ? { ...review, status: "review" as const } : review;
}
