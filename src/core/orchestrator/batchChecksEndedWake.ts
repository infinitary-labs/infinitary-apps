import { appTool } from "../axi/appToolWords";
import type { ChecksEnd } from "../batches/checksEnd";

/**
 * The last check of a held batch's version ended, or of its early run's commit after the first
 * failure there was told (docs/forge.md, "A held batch"): the batch's repair hears once what every
 * check came to, also while its own approved fix waits in line, since nothing else moves the batch.
 */
export type BatchChecksEndedFacts = {
  kind: "batch-checks-ended";
  /** The version whose checks ended: the held one, or the early run's commit. */
  head: string;
  /** The batch's pull request as its host labels it, and its page. */
  change?: string;
  url?: string;
  failed: ChecksEnd["failed"];
  cancelled?: string[];
  /** Did not pass there at first and passed since. */
  recovered?: string[];
  /** A batch of one, whose own crewmate the reader is. */
  own?: true;
  /** The batch waits for a declared fix after changes were sent back, so its version never merges. */
  awaits?: true;
  /** An early run's: the held version it adds the fix to, and the fix's task unless it is the reader's. */
  trial?: { held: string; fix?: string };
};

/** A check's state in the words a person reads it by. */
const ended = (state: string) => (state === "success" ? "passed" : state.replaceAll("_", " "));

function results({ failed, cancelled, recovered }: BatchChecksEndedFacts): string {
  const named = failed.map(({ name, also }) => {
    const others = also.map((other) => `"${other.name}" ${ended(other.state)}`);
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    return `"${name}"${others.length ? ` (with a like name: ${others.join("; ")})` : ""}`;
  });
  const quoted = (names: string[]) => names.map((name) => `"${name}"`).join(", ");
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  const parts = [
    named.length ? `Failed: ${named.join("; ")}.` : "No check fails there now.",
    cancelled?.length ? `Cancelled: ${quoted(cancelled)}.` : "",
    recovered?.length
      ? `Did not pass at first and passed when run again: ${quoted(recovered)}.`
      : "",
  ];
  return parts.filter(Boolean).join(" ");
}

export function renderBatchChecksEnded(facts: BatchChecksEndedFacts): string {
  const batch = facts.change ? ` ${facts.change}${facts.url ? ` (${facts.url})` : ""}` : "";
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  const answer = `${appTool("check_change")} batch`;
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  const reruns =
    "A project may run failed tests again inside the failed check or in a check of its own. A like name does not say which tests a check ran, so read what ran there before you count it as a rerun.";
  if (facts.trial) {
    const { held, fix } = facts.trial;
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    const next = fix
      ? `${fix}'s crewmate answers for that fix; account for these results as the batch-repair skill says if they change your answer to the hold.`
      : `${reruns} Then repair the fix in a new version, still built on ${held}, and confirm its story with ${appTool("open_change")} again; or, when every failed test passed on a rerun at ${facts.head}, declare that version with ${answer} passed.`;
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    return `Every check has ended at ${facts.head}, which is held batch${batch} at ${held} plus ${fix ? `${fix}'s` : "your"} declared fix. ${results(facts)} The batch stays held at ${held}. ${next}`;
  }
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  const which = facts.own ? "which carries only your change" : "which your task repairs";
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  const next = facts.awaits
    ? "It waits for a declared fix after changes were sent back, so account for these results in that fix."
    : facts.own
      ? `It stays held until you answer: fix a failure your change caused in a new version, or, when every failed test passed on a rerun at ${facts.head}, declare that version with ${answer} passed.`
      : `It stays held until you answer, and a fix of yours that waits in line for the next batch does not move it. Answer as the batch-repair skill says with ${answer}: passed naming ${facts.head} when every failed test passed on a rerun there, otherwise a fix, a send-back, or the failed checks run again.`;
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  return `Every check has ended at ${facts.head}, where batch${batch}, ${which}, is held. ${results(facts)} ${reruns} ${next}`;
}
