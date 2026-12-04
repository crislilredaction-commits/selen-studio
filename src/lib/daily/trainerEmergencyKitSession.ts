type Learner = { id: string; organisation_id: string; first_name?: string | null; last_name?: string | null };
type Enrolment = {
  organisation_id: string;
  session_id: string;
  learner_id: string;
  status: string | null;
  source?: string | null;
  daily_learners: Learner | Learner[] | null;
};

export function getEmergencyKitLearnerNames(rows: Enrolment[], organisationId: string, sessionId: string, trainerCopy = false): string {
  const names = new Map<string, string>();
  for (const row of rows) {
    if (row.organisation_id !== organisationId || row.session_id !== sessionId ||
        !["pending", "confirmed", "completed"].includes(row.status ?? "") ||
        (trainerCopy && row.status === "pending" && row.source !== "manual")) continue;
    const learner = Array.isArray(row.daily_learners)
      ? row.daily_learners.length === 1 ? row.daily_learners[0] : null
      : row.daily_learners;
    if (!learner || learner.id !== row.learner_id || learner.organisation_id !== organisationId) continue;
    const name = [learner.first_name, learner.last_name].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    if (name) names.set(learner.id, name);
  }
  return [...names.values()].join("\n");
}

export function eligibleEmergencyKitSession(status: unknown) {
  return !["archived", "cancelled", "canceled"].includes(String(status ?? "").trim().toLowerCase());
}

export function kitText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value) && value.every((part) => typeof part === "string")) {
    return value.map((part) => part.trim()).filter(Boolean).join("\n");
  }
  return "";
}
