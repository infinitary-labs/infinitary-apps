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
 * This reads the run instead: the signing job's latest execution names the
 * attempt whose artifact is its own, and the artifact appears once its upload
 * finished, so a zip an earlier attempt left is never taken for this one.
 *
 * The publication job reads the hosted check's list the same way
 * (docs/testing/release-publish-queue.md): needing that job instead would start
 * the Mac's own check only after it.
 */
import { splitLevel } from "./ci-job-names.mjs";

/** The signing job's purpose, after its trigger (release.yml's `release` job). */
export const SIGNING_JOB = "Build, sign and notarize (Mac)";

/** The checked zip's artifact name for the signing job's `attempt`. */
export const zipArtifactName = (attempt) => `release-handoff-${attempt}-zip`;

/** The hosted check's purpose, after its trigger (release.yml's `other_copies` job). */
export const OTHER_COPIES_JOB = "Check every copy that needs no Mac (Linux)";

/** The artifact naming every copy the hosted check passed, for that job's `attempt`. */
export const otherCopiesArtifactName = (attempt) => `other-copies-${attempt}`;

export const findSignedZip = (reading) =>
  findKept({ ...reading, purpose: SIGNING_JOB, job: "signing job", what: "checked zip", nameOf: zipArtifactName });

/** Read more often than the zip: the publication job's Mac waits meanwhile. */
export const findOtherCopies = (reading) =>
  findKept({ pauseMs: 10_000, ...reading, purpose: OTHER_COPIES_JOB, job: "hosted check", what: "list of checked copies", nameOf: otherCopiesArtifactName });

/**
 * Reads run `runId` every `pauseMs` until the artifact the job named `purpose`
 * keeps is listed, and answers its id. It fails once that job ended with no
 * artifact of its attempt listed, or ended skipped or cancelled.
 */
async function findKept({
  purpose,
  job: called,
  what,
  nameOf,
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
      const name = nameOf(keeper.run_attempt);
      const artifacts = await github.paginate(github.rest.actions.listWorkflowRunArtifacts, {
        ...repo,
        run_id: runId,
        name,
        per_page: 100,
      });
      const kept = artifacts.find((artifact) => artifact.name === name && !artifact.expired);
      if (kept) {
        log(`The ${called}'s ${what} is artifact ${kept.id}, ${name}.`);
        return kept.id;
      }
      if (keeper.status === "completed")
        throw new Error(`The ${called} ended ${keeper.conclusion} in attempt ${keeper.run_attempt} with no ${name} listed.`);
      log(`The ${called}'s attempt ${keeper.run_attempt} has not listed ${name} yet; reading again in ${pauseMs / 1000}s.`);
    } else log(`This run lists no ${called} yet; reading again in ${pauseMs / 1000}s.`);
    await pause(pauseMs);
  }
}
