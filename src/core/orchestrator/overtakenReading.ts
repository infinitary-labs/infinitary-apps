import { contributesUpstream } from "@shared/contributions";
import { type ForgeChange, isTransientForgeFailure } from "../forge";
import type { TaskDelivery } from "../storage/taskRecords";

/** A reading another one overtook: the newer facts stand, and the watch reads again past its bound too. */
export class SupersededCheckError extends Error {}
/** One a newer commit overtook: an explicit read is told to ask again. */
export class SupersededReading extends SupersededCheckError {}
export class OvertakenByWatch extends SupersededCheckError {}
// i18n-exempt: a diagnostic returned to the model that requested the check
const CONTRIBUTION_SUPERSEDED = "A newer contribution observation superseded this check reading.";

export function readsAgain(caught: unknown): boolean {
  return caught instanceof SupersededReading || isTransientForgeFailure(caught);
}

/** Throw when the delivery facts `now` overtook a reading of `read` that began from `before`. */
export function assertNotOvertaken(
  before: TaskDelivery | null | undefined,
  now: TaskDelivery | null | undefined,
  read?: ForgeChange,
): void {
  if (
    contributesUpstream(before?.contribution) &&
    (now?.headSha !== before?.headSha ||
      now?.prBase !== before?.prBase ||
      now?.prNumber !== before?.prNumber ||
      now?.prUrl !== before?.prUrl ||
      JSON.stringify(now?.contribution) !== JSON.stringify(before?.contribution))
  )
    throw new SupersededCheckError(CONTRIBUTION_SUPERSEDED);
  if (
    now?.checkTarget?.id !== before?.checkTarget?.id ||
    // open_change made another of the branch's requests current meanwhile (#354), its first
    // one included.
    (now?.prNumber !== undefined &&
      now.prNumber !== before?.prNumber &&
      now.prNumber !== read?.number)
  )
    // i18n-exempt: a failed reading's problem, served to the crewmate and the first mate
    throw new SupersededCheckError("A newer pull request selection superseded this check reading.");
  if (now?.contributionRead?.id !== before?.contributionRead?.id) {
    const Superseded = now?.contributionRead?.watched ? OvertakenByWatch : SupersededCheckError;
    throw new Superseded(CONTRIBUTION_SUPERSEDED);
  }
  // Another reading recorded a different commit meanwhile: this one's review, checks and head
  // would replace the newer facts, so none of it is recorded.
  if (
    read &&
    now?.headSha !== undefined &&
    now.headSha !== before?.headSha &&
    now.headSha !== read.headSha
  )
    // i18n-exempt: a failed reading's problem, served to the crewmate and the first mate
    throw new SupersededReading("A newer commit superseded this check reading.");
}
