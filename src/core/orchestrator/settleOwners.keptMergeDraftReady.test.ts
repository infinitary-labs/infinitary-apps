import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { APPROVED, approved } from "../../../tests/helpers/crewHarnessGit";
import { stub } from "../../../tests/helpers/githubForgeStub";
import { Ticker } from "./ticker";

// Intent: outside issue #3747's "What a fix must hold": after the click marks the draft ready, "the
// merge waits until the runs ready starts are there and have passed at that commit", with the
// approval kept, and "if one fails, the pull request and the task stay open". The runs here appear
// 30 seconds after ready, as GitHub's do. Which readings pass is
// `checkReads.draftReady.bounded.test.ts`'s; this is the kept merge over them, with the real
// GitHub reader.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

/** The stand-in's branch; the harness names the task's own by its id. */
const BRANCH = "fm/task-meter";
const APPEARS = 30_000;
const TAKES = 20_000;
const EVERY = "[opened, synchronize, reopened, ready_for_review]";

/** The task's pull request as a draft on a stand-in GitHub whose `lint` skips drafts. */
async function draftOnGitHub(types: string, lint: "success" | "failure") {
  const at: { ready?: number } = {};
  const startsOnReady = types.includes("ready_for_review");
  const runs = () => {
    const after = at.ready === undefined ? -1 : Date.now() - at.ready;
    const old = { id: 901, jobs: { label: "success", lint: "skipped" } };
    if (!startsOnReady || after < APPEARS) return [old];
    return [{ id: 902, jobs: after < APPEARS + TAKES ? null : { label: "success", lint } }, old];
  };
  const workflow = `name: ci\non:\n  pull_request:\n    types: ${types}\njobs:\n  label: {}\n  lint: {}\n`;
  const { forge } = await stub(
    {
      "GET /repos/o/r/pulls/7": () => ({
        json: {
          number: 7,
          html_url: "https://github.com/o/r/pull/7",
          node_id: "PR_7",
          state: "open",
          draft: at.ready === undefined,
          head: { sha: APPROVED, ref: BRANCH },
          base: { ref: "main" },
        },
      }),
      [`GET /repos/o/r/commits/${APPROVED}/check-runs`]: () => ({
        json: {
          check_runs: runs().flatMap((run) =>
            Object.entries(run.jobs ?? {}).map(([name, conclusion], n) => ({
              id: run.id * 10 + n,
              name,
              status: "completed",
              conclusion,
              check_suite: { id: run.id },
              app: { slug: "github-actions" },
            })),
          ),
        },
      }),
      [`GET /repos/o/r/commits/${APPROVED}/status`]: () => ({ json: { statuses: [] } }),
      "GET /repos/o/r/actions/runs": () => ({
        json: {
          workflow_runs: runs().map((run) => ({
            id: run.id,
            name: "ci",
            path: ".github/workflows/ci.yml",
            workflow_id: 5,
            check_suite_id: run.id,
            run_number: run.id,
            event: "pull_request",
            status: run.jobs ? "completed" : "in_progress",
            conclusion: run.jobs ? "success" : null,
            head_sha: APPROVED,
            pull_requests: [{ number: 7 }],
          })),
        },
      }),
      "GET /repos/o/r/contents/.github/workflows": () => ({
        json: [{ type: "file", path: ".github/workflows/ci.yml", sha: `ci ${types}` }],
      }),
      "GET /repos/o/r/contents/.github/workflows/ci.yml": () => ({
        json: { encoding: "base64", content: Buffer.from(workflow).toString("base64") },
      }),
      "POST /graphql": () => {
        at.ready = Date.now();
        return {
          json: { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } },
        };
      },
    },
    [],
    { owner: "o", name: "r" },
  );
  const h = await approved({
    forgeFor: (_repo, own) =>
      Object.assign(own, {
        readiness: at.ready === undefined ? "draft" : "clean",
        checks: async (change: Parameters<typeof forge.checks>[0]) =>
          forge.checks({ ...change, draft: at.ready === undefined }),
        markReady: async (...[change, beforeSend]: Parameters<typeof forge.markReady>) => {
          const ready = await forge.markReady({ ...change, branch: BRANCH }, beforeSend);
          own.readiness = "clean";
          return ready;
        },
      }),
  });
  h.tasks.delivery.recordChangeEvidence(h.taskId, {
    prNumber: 7,
    reviewDraft: { number: 7, draft: true },
  });
  const ticker = new Ticker({
    now: () => Date.now(),
    timers: { repeat: () => 0, cancel: () => {} },
  });
  h.supervisor.watch.startWatchdog(ticker);
  const click = async () => {
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() => expect(at.ready).toBeDefined());
  };
  /** The kept approval's own run, `after` milliseconds past ready. */
  const rerun = async (after: number) => {
    vi.setSystemTime((at.ready ?? 0) + after);
    await h.supervisor.settling.kept.runMergeAuthorization(h.taskId);
    await tick();
  };
  return { ...h, click, rerun };
}

describe("a click that marks the draft ready (#3747)", () => {
  it("keeps the approval until the checks ready starts pass, then merges once by itself", async () => {
    const h = await draftOnGitHub(EVERY, "success");
    await h.click();
    await vi.waitFor(() =>
      expect(h.authorization()).toMatchObject({ status: "standing", waiting: { on: "checks" } }),
    );
    for (const after of [1_000, APPEARS - 1, APPEARS, APPEARS + TAKES - 1]) {
      await h.rerun(after);
      expect(h.forge.merges, `${after} ms after ready`).toEqual([]);
      expect(h.authorization()?.waiting?.on).toBe("checks");
    }
    await h.rerun(APPEARS + TAKES);
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    await h.supervisor.disposeAll();
  });

  it("merges nothing when one fails, and the approval stands", async () => {
    const h = await draftOnGitHub(EVERY, "failure");
    await h.click();
    await vi.waitFor(() => expect(h.authorization()?.waiting?.on).toBe("checks"));
    for (const after of [1_000, APPEARS, APPEARS + TAKES, 3_600_000]) await h.rerun(after);
    expect(h.forge.merges).toEqual([]);
    expect(h.authorization()).toMatchObject({ status: "standing", waiting: { on: "checks" } });
    expect(h.tasks.get(h.taskId)?.delivery?.ci).toBe("red");
    await h.supervisor.disposeAll();
  });

  it("merges at once where no workflow starts on ready", async () => {
    const h = await draftOnGitHub("[opened, synchronize, reopened]", "success");
    const pressed = Date.now();
    await h.click();
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    expect(Date.now() - pressed).toBeLessThan(APPEARS);
    await h.supervisor.disposeAll();
  });
});
