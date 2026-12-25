/** What one job of a release's run keeps for another that does not wait for it
 * to end: the signing job's checked zip, and the hosted check's list of copies.
 *
 * The checked zip is found while that job still builds the disk
 * image (release.yml's `zip` job; docs/alpha.md, "The update check").
 *
 * The signing job uploads its checked zip as an artifact of its own,
 * `release-handoff-<attempt>-zip`, minutes before it finishes the disk image
 * (INF-3193). A job's outputs reach later jobs only once it ends, so the
 * update check, which reads only the zip, would wait for the disk image too.
 * This reads the run instead: the artifact appears once its upload finished,
 * and one made since the signing job's latest execution started is its own, so
 * a zip an earlier execution left is never taken for this one. The names'
 * attempts cannot tell: GitHub lists a job it did not run again under the new
 * attempt's number, keeping its start time, while its artifacts keep the old
 * number (run 51522692388).
 *
 * The publication job reads the hosted check's list the same way
 * (docs/testing/release-publish-queue.md): needing that job instead would start
 * the Mac's own check only after it.
 */
import { splitLevel } from "./ci-job-names.mjs";

/** The signing job's purpose, after its trigger (release.yml's `release` job). */
export const SIGNING_JOB = "Build, sign and notarize (Mac)";

/** The checked zip's artifact name, which ends in the attempt that made it. */
export const ZIP_ARTIFACT = /^release-handoff-\d+-zip$/;

/** The hosted check's purpose, after its trigger (release.yml's `other_copies` job). */
export const OTHER_COPIES_JOB = "Check every copy that needs no Mac (Linux)";

/** The name of the artifact listing every copy the hosted check passed. */
export const OTHER_COPIES_ARTIFACT = /^other-copies-\d+$/;

export const findSignedZip = (reading) =>
  findKept({ ...reading, purpose: SIGNING_JOB, job: "signing job", what: "checked zip", named: ZIP_ARTIFACT });

/** Read more often than the zip: the publication job's Mac waits meanwhile. */
export const findOtherCopies = (reading) =>
  findKept({ pauseMs: 10_000, ...reading, purpose: OTHER_COPIES_JOB, job: "hosted check", what: "list of checked copies", named: OTHER_COPIES_ARTIFACT });

/**
 * Reads run `runId` every `pauseMs` until the artifact the job named `purpose`
 * keeps is listed, and answers its id. It fails once that job ended with none
 * made since it started, as when it ended skipped or cancelled.
 */
async function findKept({
  purpose,
  job: called,
  what,
  named,
  github,
  repo,
  runId,
  pauseMs = 30_000,
  pause = (ms) => new Promise((done) => setTimeout(done, ms)),
  log = (line) => console.log(line),
}) {
  for (;;) {
    const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
      ...repo,
      run_id: runId,
      filter: "latest",
      per_page: 100,
    });
    const keeper = jobs.find((job) => splitLevel(job.name)?.purpose === purpose);
    if (keeper) {
      const artifacts = await github.paginate(github.rest.actions.listWorkflowRunArtifacts, {
        ...repo,
        run_id: runId,
        per_page: 100,
      });
      const started = Date.parse(keeper.started_at);
      const [kept] = artifacts
        .filter((each) => named.test(each.name) && !each.expired && Date.parse(each.created_at) >= started)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      if (kept) {
        log(`The ${called}'s ${what} is artifact ${kept.id}, ${kept.name}.`);
        return kept.id;
      }
      if (keeper.status === "completed")
        throw new Error(`The ${called} ended ${keeper.conclusion} with no ${what} listed since it started at ${keeper.started_at}.`);
      log(`The ${called} has not listed its ${what} yet; reading again in ${pauseMs / 1000}s.`);
    } else log(`This run lists no ${called} yet; reading again in ${pauseMs / 1000}s.`);
    await pause(pauseMs);
  }
}
