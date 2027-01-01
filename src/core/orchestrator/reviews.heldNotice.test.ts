import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  reportTurn,
  reviewTurn,
  served,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { recoverAtBoot } from "../bootRecovery";
import { JobEnds, memoryJobRows } from "../session/conversationRules";
import { JOB_BOUND_MS } from "./idleLadder";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const BUILDER_REPORT =
  "Intent: the meter test passes ten runs in a row. What changed: the test awaits the queue flush. Verified: pnpm test on the final commit; PR is green. Risk: low. Not done: nothing.";

describe("the reviewed tier: a missing verdict held while the reviewer works", () => {
  // Source: the approved plan's words, "hold the no-verdict notice while a
  // reviewer's own background job still runs, keep it for real missing
  // verdicts". Each order is one a reviewer's job and turns can take.
  it.each([
    { after: "the job ends and no turn answers it", end: "quiet", told: 1 },
    { after: "the job outlives the job bound", end: "stuck", told: 1 },
    {
      after: "the job ends and the next report still has no record",
      end: "report",
      told: 1,
    },
    {
      after: "the job ends and the next report records the verdict",
      end: "verdict",
      told: 0,
    },
  ] as const)(
    "holds the missing verdict while the reviewer's job runs; then, when $after, tells it $told times",
    async ({ end, told }) => {
      const repo = gitRepo();
      try {
        const builder = fakeCrewmate();
        const reviewer = fakeCrewmate();
        let job: { jobId: string; command: string; startedAt: number } | undefined;
        let reviewId = "";
        const { supervisor, tasks, repos, ops, workspace, specs } = setup(builder, {
          crewmates: [reviewer],
          hasRunningJobs: (taskId) => taskId === reviewId && job !== undefined,
          oldestRunningJob: (taskId) => (taskId === reviewId ? job : undefined),
        });
        const { repo: view } = await repos.setup({
          kind: "adopt",
          path: repo.dir,
          name: repo.name,
        });
        repos.configure(view.id, { delivery: "direct-pr" });
        const { taskId: builderId } = await supervisor.intake.commission({
          title: "Fix the meter test",
          intent: intentOf("fix it"),
          repoId: view.id,
          shape: { rigor_ask: "reviewed" },
        });
        await tick();
        await reportTurn(builder, builderId, BUILDER_REPORT);
        seedDelivery(tasks, builderId, { headSha: HEAD });
        vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
        ({ taskId: reviewId } = await supervisor.intake.commission({
          title: "Review",
          intent: intentOf("fix it"),
          shape: { review_of: builderId },
        }));
        await tick();
        const notices = () => ops.filter((line) => line.includes("with no typed review record"));

        job = { jobId: "job-1", command: "pnpm test", startedAt: Date.now() };
        await reportTurn(reviewer, reviewId, "Waiting for the tests to finish.");
        supervisor.watch.reconcileIdle(Date.now());
        expect(notices()).toEqual([]);

        if (end === "stuck") job = { ...job, startedAt: Date.now() - JOB_BOUND_MS };
        else job = undefined;
        if (end === "report" || end === "verdict") {
          await supervisor.steer.steerCrewmate(reviewId, "the tests finished");
          await tick();
          // A turn that is running will answer the held notice itself.
          supervisor.watch.reconcileIdle(Date.now());
          expect(notices()).toEqual([]);
          if (end === "verdict")
            await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "No findings.", {
              code: "clear",
              risk: { level: "low", why: "one line moves." },
            });
          else await reportTurn(reviewer, reviewId, "The tests finished.");
        }
        supervisor.watch.reconcileIdle(Date.now());
        supervisor.watch.reconcileIdle(Date.now());
        expect(notices()).toHaveLength(told);
        if (told && end !== "report")
          expect(notices()[0]).toContain("Waiting for the tests to finish.");
      } finally {
        repo.dispose();
      }
    },
  );

  // Source: the same words, across a restart. The order is the app's own boot
  // (services.ts): the ready sweep, then the first mate's wake path, then
  // `recoverAtBoot`, which puts the job the quit stopped on the reviewer's lane.
  it.each([
    { where: "here", told: 1 },
    { where: "on a computer not yet back", told: 0 },
  ] as const)(
    "after a restart tells a held missing verdict $told times for a reviewer $where",
    async ({ where, told }) => {
      const repo = gitRepo();
      try {
        const builder = fakeCrewmate();
        const reviewer = fakeCrewmate();
        const command = "pnpm test";
        let reviewId = "";
        const first = setup(builder, {
          crewmates: [reviewer],
          hasRunningJobs: (taskId) => taskId === reviewId,
          oldestRunningJob: () => ({ jobId: "job-1", command, startedAt: Date.now() }),
        });
        const { supervisor, tasks, repos, workspace } = first;
        const { repo: view } = await repos.setup({
          kind: "adopt",
          path: repo.dir,
          name: repo.name,
        });
        repos.configure(view.id, { delivery: "direct-pr" });
        const { taskId: builderId } = await supervisor.intake.commission({
          title: "Fix the meter test",
          intent: intentOf("fix it"),
          repoId: view.id,
          shape: { rigor_ask: "reviewed" },
        });
        await tick();
        await reportTurn(builder, builderId, BUILDER_REPORT);
        seedDelivery(tasks, builderId, { headSha: HEAD });
        vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
        ({ taskId: reviewId } = await supervisor.intake.commission({
          title: "Review",
          intent: intentOf("fix it"),
          shape: { review_of: builderId },
        }));
        await tick();
        await reportTurn(reviewer, reviewId, "Waiting for the tests to finish.");
        supervisor.disposeAll();
        if (where !== "here") tasks.placement.setDevice(reviewId, "other-computer");

        const woken = fakeCrewmate();
        // A real conversation takes a while to reopen, and boot does not wait for it.
        let reopen = () => {};
        const reopening = new Promise<void>((resolve) => {
          reopen = resolve;
        });
        const next = reboot(first, async () => {
          await reopening;
          return woken;
        });
        const ops: string[] = [];
        await next.watch.sweepGates(Date.now());
        next.setFirstmateHooks({
          notifyOp: (wake) => ops.push(served(wake)),
          notifyCaptainChoice: () => {},
          retryConverse: () => {},
        });
        const store = memoryJobRows();
        // Only this computer's own jobs are told at boot; another's end arrives
        // with it, so until then nothing is on the reviewer's lane.
        if (where === "here") {
          store.keep({ id: "job-1", ownerId: reviewId, command, startedAt: Date.now() });
          store.markStopped("job-1", reviewId, Date.now());
        }
        const notices = () => ops.filter((line) => line.includes("with no typed review record"));
        const recovered = recoverAtBoot({
          enteredSafeMode: false,
          jobs: new JobEnds({
            store,
            tell: (end) => next.watch.deliverJobEnd(end),
            now: () => Date.now(),
          }),
          supervisor: next,
          inbox: first.inbox,
          sweepRead: Promise.resolve(),
          now: () => Date.now(),
          broadcastEvent: () => {},
        });
        await tick();
        await recovered;
        expect(notices()).toEqual([]);
        reopen();
        await tick();

        // The turn that hears the job's end finishes with no report at all.
        if (where === "here") {
          expect(woken.promptCalls.join()).toContain(command);
          expect(notices()).toEqual([]);
          await endTurn(woken, reviewId);
        }
        next.watch.reconcileIdle(Date.now());
        next.watch.reconcileIdle(Date.now());
        expect(notices()).toHaveLength(told);
        if (told) expect(notices()[0]).toContain("Waiting for the tests to finish.");
        next.disposeAll();
      } finally {
        repo.dispose();
      }
    },
  );
});
