import { describe, expect, it } from "vitest";
import {
  findOtherCopies,
  findSignedZip,
  OTHER_COPIES_ARTIFACT,
  OTHER_COPIES_JOB,
  SIGNING_JOB,
  ZIP_ARTIFACT,
} from "../scripts/release-zip.mjs";
import { loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

/**
 * The velocity review's fix 3, the captain's pick "start the update check
 * from the zip": in alpha.119 the update check waited 7.9 minutes for the
 * signing job's disk image, though it reads only the zip that job uploaded
 * before it. The zip job reads the run for that zip instead (docs/alpha.md,
 * "The update check"). Each reading below is one the run's jobs and artifacts
 * lists answer, newest attempt first.
 */
type Job = {
  name: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  started_at: string;
};
type Artifact = { id: number; name: string; expired: boolean; created_at: string };
type Reading = { jobs: Job[]; artifacts: Artifact[] };

// Release run 51522692388's own times: its signing job ran once, in attempt 1,
// and attempt 2 reran the jobs after it.
const FIRST = "2026-12-24T06:10:12Z";
const FIRST_ZIP = "2026-12-24T06:41:24Z";
const SECOND = "2026-12-24T08:16:32Z";
const SECOND_ZIP = "2026-12-24T08:47:44Z";

type Step = { id?: string; name?: string; run?: string; with?: Record<string, string> };
const release = loadYamlFile(".github/workflows/release.yml") as {
  jobs: Record<"release" | "other_copies", { name: string; steps: Step[] }>;
};
const signingName = workflowString(String(release.jobs.release.name), {
  needs: { resolve: { outputs: { trigger: "Automatic alpha" } } },
});
const signing = (
  status: string,
  conclusion: string | null,
  attempt = 1,
  started_at = attempt === 1 ? FIRST : SECOND,
): Job => ({ name: signingName, status, conclusion, run_attempt: attempt, started_at });
const linux: Job = {
  name: "Automatic alpha · Linux packages / Automatic alpha · Build the Linux packages",
  status: "completed",
  conclusion: "success",
  run_attempt: 1,
  started_at: "2026-12-24T06:05:05Z",
};

/** Runs the finder over `readings`, one per read of the run, the last one repeated. */
async function find(readings: Reading[], finder: typeof findSignedZip = findSignedZip) {
  const asked: string[] = [];
  const pauses: number[] = [];
  const lines: string[] = [];
  let at = 0;
  const reading = (): Reading =>
    readings[Math.min(at, readings.length - 1)] ?? { jobs: [], artifacts: [] };
  const listJobsForWorkflowRun = Symbol("jobs");
  const listWorkflowRunArtifacts = Symbol("artifacts");
  const github = {
    rest: { actions: { listJobsForWorkflowRun, listWorkflowRunArtifacts } },
    paginate: async (method: symbol, parameters: Record<string, unknown>) => {
      expect(parameters).toMatchObject({
        owner: "infinitary-labs",
        repo: "infinitary-apps",
        run_id: 47240127936,
      });
      if (method === listJobsForWorkflowRun) {
        expect(parameters.filter).toBe("latest");
        asked.push("jobs");
        return reading().jobs;
      }
      asked.push("artifacts");
      return reading().artifacts;
    },
  };
  const result = finder({
    github,
    repo: { owner: "infinitary-labs", repo: "infinitary-apps" },
    runId: 47240127936,
    pause: async (ms) => {
      pauses.push(ms);
      at++;
      // A reading the finder keeps repeating would loop without end.
      if (at > readings.length + 2) throw new Error(`still reading after ${at} pauses`);
    },
    log: (line) => lines.push(line),
  });
  return { result, asked, pauses, lines };
}

describe("finding the signing job's checked zip", () => {
  it("reads the signing job by the name release.yml gives it", () => {
    expect(signingName).toBe(`Automatic alpha · ${SIGNING_JOB}`);
    // The name the signing job's zip step gives its artifact, and not its disk image's.
    const zipStep = (release.jobs.release.steps ?? []).find((step) => step.id === "handoff-zip");
    const named = /name=(\S+?)\\n/.exec(
      zipStep?.run?.replaceAll(/\$\{env\.RUN_ATTEMPT\}/g, "2") ?? "",
    )?.[1];
    expect(named).toMatch(ZIP_ARTIFACT);
    expect("release-handoff-2").not.toMatch(ZIP_ARTIFACT);
  });

  const zip = { id: 4710, name: "release-handoff-1-zip", expired: false, created_at: FIRST_ZIP };
  const again = { id: 4790, name: "release-handoff-2-zip", expired: false, created_at: SECOND_ZIP };

  it("waits while the signing job runs and answers its zip once listed, before the job ends", async () => {
    const found = await find([
      { jobs: [linux], artifacts: [] },
      { jobs: [linux, signing("in_progress", null)], artifacts: [] },
      { jobs: [linux, signing("in_progress", null)], artifacts: [zip] },
    ]);
    await expect(found.result).resolves.toBe(4710);
    expect(found.pauses).toEqual([30_000, 30_000]);
    expect(found.asked).toEqual(["jobs", "jobs", "artifacts", "jobs", "artifacts"]);
    expect(found.lines.at(-1)).toBe(
      "The signing job's checked zip is artifact 4710, release-handoff-1-zip.",
    );
  });

  it("never takes a zip an earlier attempt left for the signing job running again", async () => {
    const found = await find([
      { jobs: [signing("in_progress", null, 2)], artifacts: [zip] },
      { jobs: [signing("in_progress", null, 2)], artifacts: [zip, again] },
    ]);
    await expect(found.result).resolves.toBe(4790);
  });

  // As GitHub answered for run 51522692388: the job it did not run again is
  // listed as attempt 2, with the start of attempt 1.
  it("keeps the zip of a signing job the attempt did not run again", async () => {
    const kept = await find([
      { jobs: [signing("completed", "success", 2, FIRST)], artifacts: [zip] },
    ]);
    await expect(kept.result).resolves.toBe(4710);
  });

  it("fails once the signing job ended with no zip of its own", async () => {
    const found = await find([
      { jobs: [signing("in_progress", null, 2)], artifacts: [] },
      { jobs: [signing("completed", "cancelled", 2)], artifacts: [zip] },
    ]);
    await expect(found.result).rejects.toThrow(
      `The signing job ended cancelled with no checked zip listed since it started at ${SECOND}.`,
    );
  });
});

/**
 * INF-17887's plan ("no cask, old cask or feed moves until both checks pass"):
 * the publication job's Mac reads the run for the hosted check's list, which
 * that check keeps only once every copy passed.
 */
describe("finding the hosted check's list of copies", () => {
  const { name, steps } = release.jobs.other_copies;
  const checkName = workflowString(String(name), {
    needs: { resolve: { outputs: { trigger: "Requested stable" } } },
  });

  it("reads the check by the name release.yml gives it, and keeps its list last", () => {
    expect(checkName).toBe(`Requested stable · ${OTHER_COPIES_JOB}`);
    const last = steps.at(-1);
    expect(workflowString(last?.with?.name ?? "", { github: { run_attempt: "2" } })).toMatch(
      OTHER_COPIES_ARTIFACT,
    );
  });

  // Formal verification, a bounded check: every state GitHub gives a job, in a
  // check that ran again in attempt 2 and one attempt 2 only carried over, with
  // every set of its lists: attempt 1's, attempt 2's, an expired one and another artifact.
  it("answers only a list the check's own latest execution kept, whatever state the run is in", async () => {
    const states = [
      ...["queued", "in_progress", "waiting", "pending"].map((status) => [status, null] as const),
      ...[
        "success",
        "failure",
        "cancelled",
        "skipped",
        "timed_out",
        "neutral",
        "action_required",
        "startup_failure",
      ].map((conclusion) => ["completed", conclusion] as const),
    ];
    const lists: Artifact[] = [
      { id: 1, name: "other-copies-1", expired: false, created_at: FIRST_ZIP },
      { id: 2, name: "other-copies-2", expired: false, created_at: SECOND_ZIP },
      { id: 3, name: "other-copies-2", expired: true, created_at: SECOND_ZIP },
      { id: 4, name: "release-handoff-2", expired: false, created_at: SECOND_ZIP },
    ];
    let tried = 0;
    for (const [status, conclusion] of states)
      for (const ranAgain of [true, false])
        for (let set = 0; set < 2 ** lists.length; set++) {
          const artifacts = lists.filter((_, at) => set & (1 << at));
          const ids = artifacts.map(({ id }) => id);
          // GitHub numbers both alike; only the start differs.
          const started_at = ranAgain ? SECOND : FIRST;
          const job = { name: checkName, status, conclusion, run_attempt: 2, started_at };
          const found = await find(
            [{ jobs: [signing("completed", "success", 2, FIRST), job], artifacts }],
            findOtherCopies,
          );
          const label = `${status} ${conclusion}, ran again ${ranAgain}, lists ${ids}`;
          const own = ids.includes(2) ? 2 : !ranAgain && ids.includes(1) ? 1 : null;
          if (own !== null) await expect(found.result, label).resolves.toBe(own);
          else
            await expect(found.result, label).rejects.toThrow(
              status === "completed"
                ? `The hosted check ended ${conclusion} with no`
                : "still reading",
            );
          tried++;
        }
    expect(tried).toBe(12 * 2 * 16);
  });
});
