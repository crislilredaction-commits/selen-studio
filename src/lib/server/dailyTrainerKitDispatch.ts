import { trainerKitWindowState } from "@/lib/daily/trainerEmergencyDeliveryWindow";
import type { readCurrentTrainerKitReview } from "@/lib/server/dailyTrainerKitApproval";

type Review = NonNullable<Awaited<ReturnType<typeof readCurrentTrainerKitReview>>>;
type Finish = "accepted" | "uncertain" | "skipped";
type Message = {
  idempotencyKey: string; to: string; subject: string; text: string;
  attachment: { filename: string; content: Uint8Array };
};

/**
 * Transport-agnostic contract; no real provider or scheduled route in this lot.
 * reserve must atomically validate approval/version/window and be exclusive per session;
 * on an ambiguous provider result, a reservation must never become retryable.
 */
export async function dispatchApprovedTrainerKit({
  clock, readCurrent, readApprovedKey, notificationsPaused, reserve, finish, transport,
}: {
  clock: () => number;
  readCurrent: () => Promise<Review | null>;
  readApprovedKey: () => Promise<string | null>;
  notificationsPaused: (organisationId: string) => Promise<boolean>;
  reserve: (review: Review) => Promise<string | null>;
  finish: (token: string, state: Finish, providerId?: string) => Promise<void>;
  transport: (message: Message) => Promise<void | string>;
}) {
  const review = await readCurrent();
  if (!review || trainerKitWindowState(review.window,clock()) !== "ready" ||
      await notificationsPaused(review.organisationId) || await readApprovedKey() !== review.key) return "skipped";
  const token = await reserve(review);
  if (!token) return "skipped";
  let latest: Review | null;
  try {
    latest = await readCurrent();
    if (!latest || latest.key !== review.key || await readApprovedKey() !== review.key ||
        await notificationsPaused(review.organisationId) || trainerKitWindowState(latest.window,clock()) !== "ready") {
      await finish(token,"skipped");
      return "skipped";
    }
  } catch {
    // No transport call was made; if finish fails the reservation remains blocked.
    await finish(token,"skipped");
    return "skipped";
  }
  let providerId: void | string;
  try {
    providerId = await transport({
      idempotencyKey: `studio-trainer-kit/${review.sessionId}/${review.userId}`,
      to: latest.to, subject: latest.subject, text: latest.body,
      attachment: { filename: latest.filename, content: latest.attachment },
    });
  } catch {
    await finish(token,"uncertain");
    return "uncertain";
  }
  // Persistent reservation already exists even if recording the provider acknowledgement fails.
  await finish(token,"accepted",typeof providerId === "string" ? providerId : undefined);
  return "accepted";
}
