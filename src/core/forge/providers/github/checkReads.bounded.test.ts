import { describe, expect, it } from "vitest";
import { checkSnapshotSummary } from "../../../../shared/checkSnapshot";
import { GitHubChecks } from "./checkReads";

// Bounded check of when an earlier workflow run's check stops holding a
// version (INF-12323, after captain F26 and INF-4584). The rule, written from
// the approved plan before the code: for runs of one workflow started by one
// event at one version, a version reads green only when every run finished
// and each check name's newest check passed, except that a newest check that
// was cancelled holds nothing once a later run of that workflow and event
// passed; a failed, timed-out or action-required check is decided only by a
// later check of its name.
type RunState = "in_progress" | "success" | "failure" | "cancelled";
type CheckState = "absent" | "success" | "cancelled" | "failure" | "timed_out" | "action_required";
type Run = { state: RunState; checks: CheckState[] };

const HEAD = "800210ea1e751e235d5896065f0b39c6d047f6a7";

/** What the rule says the reading of finished runs is; while one runs, it is never green. */
function expected(runs: Run[], names: number): "green" | "red" | "pending" {
  if (runs.some((run) => run.state === "in_progress")) return "pending";
  let passed = false;
  for (let name = 0; name < names; name++) {
    const newest = runs.findLastIndex((run) => run.checks[name] !== "absent");
    if (newest === -1) continue;
    const state = runs[newest]?.checks[name];
    if (state === "success") {
      passed = true;
      continue;
    }
    const passedLater = runs.slice(newest + 1).some((run) => run.state === "success");
    if (state === "cancelled" && passedLater) continue;
    return "red";
  }
  // A reading left with no check at all stays pending (the empty-reading rule).
  return passed ? "green" : "pending";
}

async function overall(runs: Run[]) {
  const workflowRuns = runs.map((run, at) => ({
    id: 100 + at,
    check_suite_id: 1000 + at,
    workflow_id: 7,
    event: "workflow_dispatch",
    run_number: at + 1,
    head_sha: HEAD,
    status: run.state === "in_progress" ? "in_progress" : "completed",
    conclusion: run.state === "in_progress" ? null : run.state,
  }));
  const checkRuns = runs.flatMap((run, at) =>
    run.checks.flatMap((state, name) =>
      state === "absent"
        ? []
        : [
            {
              name: `job ${name}`,
              status: "completed",
              conclusion: state,
              check_suite: { id: 1000 + at },
            },
          ],
    ),
  );
  const checks = new GitHubChecks({
    place: "GitHub",
    repoPath: "/repos/octo/meter",
    source: "octo/meter",
    read: async () => ({ total_count: workflowRuns.length, workflow_runs: workflowRuns }),
    pages: async <T>(path: string, itemsOf: (page: unknown) => T[]) => ({
      items: path.endsWith("/check-runs")
        ? itemsOf({ check_runs: checkRuns })
        : itemsOf({ statuses: [] }),
      complete: true,
    }),
  } as ConstructorParameters<typeof GitHubChecks>[0]);
  const facts = await checks.read({ url: null, branch: "b", headSha: HEAD });
  return checkSnapshotSummary({ headSha: HEAD, ...facts, absenceDeclared: false }).overall;
}

function* sequences<T>(choices: readonly T[], length: number): Generator<T[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of sequences(choices, length - 1))
    for (const choice of choices) yield [...rest, choice];
}

async function sweep(runStates: RunState[], checkStates: CheckState[], names: number) {
  const perRun: Run[] = [];
  for (const state of runStates)
    for (const checks of sequences(checkStates, names)) perRun.push({ state, checks });
  let cases = 0;
  for (let length = 1; length <= 3; length++)
    for (const runs of sequences(perRun, length)) {
      const want = expected(runs, names);
      const read = await overall(runs);
      const finished = runs.every((run) => run.state !== "in_progress");
      if (finished ? read !== want : read === "green")
        expect({ runs, read }).toEqual({ runs, read: want });
      cases++;
    }
  return cases;
}

const RUN_STATES: RunState[] = ["in_progress", "success", "failure", "cancelled"];

describe("an earlier run's check against later runs of its workflow (bounded)", () => {
  it("every case of up to 3 runs and 2 check names, each passed, cancelled, failed or missing", async () => {
    expect(await sweep(RUN_STATES, ["absent", "success", "cancelled", "failure"], 2)).toBe(
      64 + 64 ** 2 + 64 ** 3,
    );
  }, 120_000);

  it("every case of up to 3 runs and 1 check name in each state", async () => {
    const states: CheckState[] = [
      "absent",
      "success",
      "cancelled",
      "failure",
      "timed_out",
      "action_required",
    ];
    expect(await sweep(RUN_STATES, states, 1)).toBe(24 + 24 ** 2 + 24 ** 3);
  });
});
