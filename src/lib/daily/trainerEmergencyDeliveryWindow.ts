// Session date/time values are wall times in Europe/Paris, not the server's TZ.
const paris = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

const DAY = 86_400_000;
const dayMs = (date: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const parsed = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date ? parsed : NaN;
};
const wallMatches = (date: string, time: string) => {
  const target = `${date} ${time.length === 5 ? time + ":00" : time}`;
  const wall = Date.parse(target.replace(" ", "T") + "Z");
  // Offsets on either side account for DST fold/gap without assuming a UTC offset.
  const offsets = [-DAY, 0, DAY].map((delta) => {
    const probe = wall + delta;
    return Date.parse(paris.format(probe).replace(" ", "T") + "Z") - probe;
  });
  return [...new Set(offsets.map((offset) => wall - offset))]
    .filter((timestamp) => paris.format(timestamp) === target).sort((a, b) => a - b);
};

export function trainerKitDeliveryWindow({
  startDate, createdAt, scheduleBlocks,
}: {
  startDate: unknown;
  createdAt: unknown;
  scheduleBlocks: unknown;
}) {
  if (typeof startDate !== "string" || typeof createdAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(createdAt)) return null;
  const startDay = dayMs(startDate);
  const created = Date.parse(createdAt);
  if (!Number.isFinite(startDay) || !Number.isFinite(created)) return null;
  const dayBlocks = Array.isArray(scheduleBlocks)
    ? scheduleBlocks.filter((x) => x && typeof x === "object" && x.date === startDate)
    : [];
  const validTimes = dayBlocks.map((x) =>
    typeof x.start === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(x.start)
      ? (x.start.length === 5 ? x.start + ":00" : x.start) : "").sort();
  const reliable = validTimes.length > 0 && validTimes.every(Boolean);
  const clock = reliable ? validTimes[0] : "00:00:00";
  const cutoff = wallMatches(startDate, clock)[0] ?? wallMatches(startDate, "00:00:00")[0];
  const dueDate = new Date(startDay - 3 * DAY).toISOString().slice(0, 10);
  const candidates = wallMatches(dueDate, clock);
  // A spring-forward gap has no exact wall time; do not authorize before J−3.
  const due = candidates.at(-1) ?? wallMatches(dueDate, "00:00:00")[0];
  const earliest = Math.max(created, due);
  if (!Number.isFinite(earliest) || !Number.isFinite(cutoff) || earliest >= cutoff) return null;
  return { earliest, cutoff, dueDate, startDate, reliableTime: reliable && wallMatches(startDate, clock).length > 0 };
}

export type TrainerKitWindow = NonNullable<ReturnType<typeof trainerKitDeliveryWindow>>;

export function trainerKitWindowState(window: TrainerKitWindow, now: number) {
  if (!Number.isFinite(now) || now >= window.cutoff) return "closed";
  return now < window.earliest ? "waiting" : "ready";
}
