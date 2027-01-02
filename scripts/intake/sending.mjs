/**
 * What GitHub's side of intake does, and the clock that keeps it and the local rounds apart
 * (docs/outside-intake.md, "On GitHub"). Both sides read this one file, so they change over at the
 * same moment: GitHub has an issue nobody answered until it answers or labels it, and one owed a
 * later reply until that was owed for `LOCAL_AFTER`; an issue with a hand-off label is the local
 * rounds' at once.
 */

const MINUTE = 60_000;

/** This file, as a path from the project's top: the posting job reads it on main again (`readSetting`). */
export const SETTING_FILE = "scripts/intake/sending.mjs";

/** Off, GitHub's side stores its decisions and writes nothing, and the local rounds list every owed item. */
export const GITHUB_HANDS_OVER = true;

/** Off while GITHUB_HANDS_OVER is on, a bug GitHub's side would answer is labeled for the local rounds instead. */
export const GITHUB_REPLIES = true;

/**
 * The two settings in another version of this file, given as text and never run. A setting is on
 * only when its line reads exactly as above, so a version that lost or reworded it writes nothing,
 * and replies are never on alone: the local rounds would answer the same issue.
 */
export function readSetting(text) {
  const on = (name) => new RegExp(`^export const ${name} = true;$`, "m").test(text);
  const handsOver = on("GITHUB_HANDS_OVER");
  return { handsOver, replies: handsOver && on("GITHUB_REPLIES") };
}

/**
 * Off, GitHub starts and reruns no outside pull request's checks (start-checks.mjs), and each version
 * waits for a maintainer's click again. It stands apart from the two above, which are about issues.
 */
export const GITHUB_STARTS = true;

/** GITHUB_STARTS in another version of this file, given as text and read as `readSetting` reads the others. */
export const readStarts = (text) => /^export const GITHUB_STARTS = true;$/m.test(text);

/** Off, GitHub asks no author for a missing basic (basics-post.mjs), and the crew's review asks again. */
export const GITHUB_ASKS_BASICS = true;

/** GITHUB_ASKS_BASICS in another version of this file, given as text and read as `readSetting` reads the others. */
export const readAsksBasics = (text) => /^export const GITHUB_ASKS_BASICS = true;$/m.test(text);

/**
 * Off, GitHub's reviews of outside pull requests (docs/outside-intake.md, "Reviewed on GitHub") keep
 * what they would say as run artifacts and write nothing, and every review is the crew's.
 */
export const GITHUB_REVIEWS = false;

/** GITHUB_REVIEWS in another version of this file, given as text and read as `readSetting` reads the others. */
export const readReviewsSetting = (text) => /^export const GITHUB_REVIEWS = true;$/m.test(text);

/**
 * How long GitHub alone has an unlabeled issue owed a later reply, and how long it may leave one
 * nobody answered before a round's list names it.
 */
export const LOCAL_AFTER = 6 * 60 * MINUTE;

/**
 * How long before an issue is `LOCAL_AFTER` old GitHub stops posting on it, longer than one post can
 * take to land. A round may list an unlabeled issue nobody answered by its newer words, but only one
 * at least that old (`onGitHubsList`), so the two never answer it at once. GitHub still reads and
 * drafts a later one, and hands it over with its draft.
 */
export const POST_MARGIN = 15 * MINUTE;

/** When GitHub has left an unlabeled issue owed an answer since `iso` for too long, in milliseconds. */
export const localFrom = (iso) => Date.parse(iso) + LOCAL_AFTER;

/**
 * Whether an unlabeled issue owed an answer since `iso` is on GitHub's list, and so not on a local
 * round's: always while the crew never `answered` it, so its first reply has one author. Each list
 * asks this one question, so an issue both date alike is on exactly one. One
 * whose oldest unanswered words come before the comments a side read is dated there by its newer
 * words, or not at all: until that side's next full sweep it can be on both lists or on neither.
 * GitHub posts nothing there, since `postsUntil` counts from its filing.
 */
export const onGitHubsList = (iso, now, { answered }) => !answered || now < localFrom(iso);

/** The moment from which GitHub posts no first reply on an issue filed at `iso`, in milliseconds. */
export const postsUntil = (iso) => localFrom(iso) - POST_MARGIN;

/**
 * The start of either side's window, from when its previous one started. While GitHub's side hands over,
 * a later reply may stay owed for `LOCAL_AFTER` before the local rounds take it, so both look that
 * much further back: else an older issue's new comment would read as owed a later reply.
 */
export const windowOf = (since, sends = GITHUB_HANDS_OVER) => (since === null || !sends ? since : new Date(Date.parse(since) - LOCAL_AFTER).toISOString());

/** How long after a bug got its "needs reproduce" the lab may start it. At half of today's places a day, 13 of its first 59 bugs waited for one, the longest 8.6 hours. */
export const START_HOURS = 8;
/** The longest a try takes from its start to its stored result: its jobs' limits sum to 3 hours, and waiting for GitHub's machines comes on top. */
export const TRY_HOURS = 4;
/** The crew has every bug GitHub did not reproduce this long after it got its label, at most. */
export const WAIT_HOURS = START_HOURS + TRY_HOURS;

/** A bug's turn (reproduce/who-tries.mjs) as it stands at `now`: GitHub's time can pass before the next hand-off says so. */
const standing = (tries, now) => (tries.by === "github" && now >= Date.parse(tries.crewFrom) ? { by: "crew", why: "late", from: tries.crewFrom, ...(tries.onMac ? { onMac: true } : {}) } : tries);

/**
 * Whose an open issue is as a round finds it. `item` is its entry in the newest hand-off's index,
 * made at `handedAt`. One that hand-off says nothing of got its label since, so the next one will
 * say; the round waits for that as long as for a try.
 */
export function whoTriesNow({ labels, updatedAt, item, handedAt, now }) {
  if (!labels.includes("needs reproduce")) return { by: "crew", why: "unlabeled", from: null };
  if (item?.tries) return standing(item.tries, now);
  const newest = Math.max(0, ...[updatedAt, handedAt].map((time) => Date.parse(time)).filter((time) => !Number.isNaN(time)));
  return standing({ by: "github", crewFrom: new Date(newest + WAIT_HOURS * 60 * MINUTE).toISOString() }, now);
}

/** Why a bug is the crew's, as a proposer reads it. */
const WHY_CREW = {
  unlabeled: 'it carries no "needs reproduce", so GitHub never tries it',
  noDigest: "GitHub has no steps of it",
  noVersion: "it names no version with a release tag",
  noMachine: "it needs a phone, which GitHub has none of",
  off: "reproduction on GitHub was off",
  late: "GitHub did not finish a try in time",
  "not-reproduced": "GitHub did not reproduce it",
  unconfirmed: "GitHub's second run did not see the failure",
  flagged: "the model's checks ended GitHub's try",
  stopped: "GitHub's watcher stopped the try",
  limited: "the plan's limit ended GitHub's try",
  failed: "GitHub lost the try",
};

/** What a proposer is told of one issue, before it files a step. */
export function triesLine(number, tries) {
  if (tries.by === "nobody") return `#${number}: GitHub reproduced it, so file no reproduce step.`;
  if (tries.by === "github") return `#${number}: GitHub tries it, until ${tries.crewFrom} at the latest, so file no reproduce step.`;
  return `#${number}: the crew tries it${tries.onMac ? " on a Mac" : ""}, since ${WHY_CREW[tries.why] ?? "GitHub ended its try"}.`;
}

/**
 * Off, GitHub thanks nobody when their work ships (docs/outside-intake.md, "Thanked on GitHub"), and
 * the maintainer turns the Outside intake thank-yous rule on again in its place. It stands apart from
 * GITHUB_HANDS_OVER and GITHUB_REPLIES: a thank-you is no first reply.
 */
export const GITHUB_THANKS = true;

/** `GITHUB_THANKS` in another version of this file, read as `readSetting` reads the others. */
export const readThanksSetting = (text) => /^export const GITHUB_THANKS = true;$/m.test(text);

/**
 * Off, GitHub stores which issues a release already fixed or an older open one covers and closes none
 * (docs/outside-intake.md, "Closed on GitHub"). It stands apart from the settings above: those are
 * about issues that wait for an answer.
 */
export const GITHUB_CLOSES = false;

/** `GITHUB_CLOSES` in another version of this file, read as `readSetting` reads the others. */
export const readClosesSetting = (text) => /^export const GITHUB_CLOSES = true;$/m.test(text);

/**
 * Off, GitHub tells no reporter what the crew's test of their bug found (docs/outside-intake.md, "Told
 * on GitHub"), and a round drafts that reply again. It stands apart from the settings above: no list
 * starts it, only the crewmate who tested the bug.
 */
export const GITHUB_TELLS_RESULTS = true;

/** `GITHUB_TELLS_RESULTS` in another version of this file, read as `readSetting` reads the others. */
export const readTellsSetting = (text) => /^export const GITHUB_TELLS_RESULTS = true;$/m.test(text);
