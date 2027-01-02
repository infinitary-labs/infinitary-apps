/**
 * The repairs main made of its own tests that an outside version must hold before its checks start
 * (docs/outside-intake.md, "A version that conflicts with main").
 *
 * GitHub checks an outside version on the merge with main it made when the version was pushed, and a
 * run allowed or rerun later keeps that merge. A version older than a repair here so fails what main
 * has since repaired, however often its checks run, until main is brought in.
 *
 * This is the one list of them and the one rule for who lacks one: scripts/intake/start-checks.mjs
 * starts no check of such a version and hands it over, and scripts/failed-checks.mjs leaves its author
 * out of it. A repair joins the list in a change of its own once it is on main, since a batch gives it
 * its commit and its time, and leaves once no open pull request's version is older.
 */

/**
 * `commit` is the repair on main, `landed` when the merge that brought it there landed, which is later
 * than the commit's own date, and `what` the tests it repaired.
 */
export const MAIN_REPAIRS = Object.freeze([
  Object.freeze({
    commit: "152aad5910d9c323176a339bb7fd1cd3aa7de5df",
    landed: "2027-01-01T04:04:42Z",
    what: "tests that passed only until the end of December",
  }),
]);

const PASSED = ["success", "skipped", "neutral"];

/**
 * The first repair a version lacks, by the newest run of each of its workflows, or null: one of them
 * was made before the repair landed and has not passed. GitHub makes a version's runs with its merge,
 * and a run keeps its `created_at` through every attempt.
 */
export const repairLacked = (runs, now = Date.now()) =>
  MAIN_REPAIRS.find(({ landed }) => {
    const at = Date.parse(landed);
    return at <= now && runs.some((run) => !PASSED.includes(run.conclusion) && Date.parse(run.created_at) < at);
  }) ?? null;
