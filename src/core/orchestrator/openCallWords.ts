/**
 * How every reader of a turn's open calls names one: the note on the task's
 * Activity, the crew status answer, the context block's crew row, the stall card
 * of a quiet running turn and the quiet, hold-missed, steer-unread and
 * work-stopped wakes. A call is listed from its start until the app hears its
 * end, so the app knows only that no result has reached it, not that the
 * crewmate is inside the call.
 */

/** `no result from Bash for 21m` (a duration) or `no result from Bash since 2026-…` (a time). */
export function noResultFrom(tool: string, when: string, step?: string): string {
  // i18n-exempt: the crew's operating words, served to the first mate and written in English like the quiet note
  return `no result from ${tool} ${when}${step ? ` at ${step}` : ""}`;
}

/** The wake's one sentence on what a listed call proves, so the first mate checks before treating it as hung. */
// i18n-exempt: a wake served to the first mate, not shown to a person
export const LISTED_CALL_CAUTION =
  "A call listed with no result may already have returned: check the crewmate's saved session before treating it as hung.";
