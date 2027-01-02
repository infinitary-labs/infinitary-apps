import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AttachmentRef } from "@shared/attachments";
import { cardNavigationParts } from "@shared/cardParts";
import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  reviewTurn,
  setup,
  tick,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { pngImage } from "../../../tests/helpers/images";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { keepImages } from "../attachments";
import { DeviceOutOfReachError } from "../connection/connection";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { CrewMachines } from "../placed/crewMachines";
import { bindTool } from "../session/tools";
import type { CrewmateSpec } from "./crewSession";
import { IDLE_NUDGE_TEXT } from "./idleWakes";
import { REVIEW_NEW_HEAD_NEXT, REVIEWER_IDLE_NEXT, reviewFindingsNext } from "./reportWakes";
import { PUSH_CONDITION_CONFIRM, pushConditionLine, renderReviewBrief } from "./reviewBrief";
import { renderReviewHistory } from "./reviewHistory";
import { mayWait } from "./routineWakes";
import { renderWake } from "./wakes";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Session audit finding E: the host delivers routine review work; only decisions wake the first mate.
const received = (crew: ReturnType<typeof fakeCrewmate>) =>
  [...crew.promptCalls, ...vi.mocked(crew.steer).mock.calls.map(([text]) => text)].join("\n");

describe("the reviewed tier (delivery rigor phase 2)", () => {
  const BUILDER_REPORT =
    "Intent: the meter test passes ten runs in a row. What changed: the test awaits the queue flush. Verified: pnpm test on the final commit; PR is green. Risk: low. Not done: nothing.";
  const HEAD = "0123456789abcdef0123456789abcdef01234567";
  const RACY = {
    id: "F1",
    severity: "error" as const,
    file: "src/meter.test.ts",
    line: 12,
    text: "racy",
    action: "auto-fix" as const,
  };
  const NOTE = {
    id: "F1",
    severity: "info" as const,
    file: "src/meter.ts",
    line: 1,
    text: "a note",
    action: "no-op" as const,
  };

  it("the served text of every review verdict wake (the typed envelope, P3)", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const reviewer2 = fakeCrewmate();
      const env = setup(builder, {
        routedModel: { provider: "openai-codex", id: "gpt-5.5" },
        crewmates: [reviewer, reviewer2],
      });
      const { supervisor, tasks, repos, ops, workspace, specs } = env;
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, builderId, BUILDER_REPORT);
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      const before = ops.length;
      await reportTurn(reviewer, reviewId, "Standing by for the new head, nothing to say yet.");
      (specs[1] as CrewmateSpec).onCard?.({
        title: "A finding to look at",
        body: "<p>One finding.</p>",
        actions: [],
      });
      await tick();
      await supervisor.steer.steerCrewmate(reviewId, "review again");
      await tick();
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "The test is racy.", {
        code: "findings",
        findings: [RACY],
        risk: { level: "medium", why: "one line moves." },
      });
      await supervisor.steer.steerCrewmate(reviewId, "review again");
      await tick();
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "no access to the branch", {
        code: "blocked",
      });
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      await supervisor.steer.steerCrewmate(reviewId, "review again");
      await tick();
      seedDelivery(tasks, builderId, {
        liveValidation: noSurfaceProof(tasks.get(reviewId)!.delivery!.headSha!, reviewId),
      });
      seedDelivery(tasks, reviewId, {
        validationAssignment: {
          head: tasks.get(reviewId)!.delivery!.headSha!,
          revision: 1,
          scenarioRevision: 1,
          effects: [],
        },
      });
      // Info findings ride a clear review and never block (the no-mistakes rule).
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "A note only.", {
        code: "clear",
        findings: [NOTE],
      });
      const reviewKey = tasks.get(reviewId)?.key;
      expect(received(builder)).toContain("F1 error src/meter.test.ts:12 racy - auto-fix");
      expect(received(builder)).toContain("The review passed. Follow your brief's delivery");
      expect(ops.slice(before)).toEqual([
        `[fm-op] crewmate 2 reported on review task ${reviewId} "Review: Fix the meter test" - the review of task ${builderId} "Fix the meter test" - with no typed review record, so no verdict was recorded: Standing by for the new head, nothing to say yet. ${REVIEWER_IDLE_NEXT}`,
        `[fm-op] crewmate 2 reported on review task ${reviewId} "Review: Fix the meter test" - the review of task ${builderId} "Fix the meter test" - with verdict blocked: no access to the branch\n${renderReviewHistory([{ kind: "round", at: 0, review: reviewKey ?? "", verdict: "findings", head: HEAD, findings: ["F1 error src/meter.test.ts:12 racy - auto-fix"] }])}\n Its card on the captain's screen: card-${reviewId}-1 (note) "A finding to look at". ${reviewFindingsNext()}`,
      ]);
      // The builder changes its code after the pass, so the pass no longer covers it.
      vi.mocked(workspace.reviewChangeReading).mockImplementation(async (_dir, sha) =>
        sha.padEnd(64, "0"),
      );
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD.replace("0123", "4567"));
      const { taskId: r2 } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      const b2 = ops.length;
      vi.mocked(workspace.branchHead).mockResolvedValue(null);
      seedDelivery(tasks, builderId, {
        liveValidation: noSurfaceProof(tasks.get(r2)!.delivery!.headSha!, r2),
      });
      seedDelivery(tasks, r2, {
        validationAssignment: {
          head: tasks.get(r2)!.delivery!.headSha!,
          revision: 1,
          scenarioRevision: 1,
          effects: [],
        },
      });
      await reviewTurn({ tasks, specs }, reviewer2, 2, r2, "No findings.", {
        code: "clear",
        risk: { level: "low", why: "small." },
      });
      expect(ops.slice(b2)).toEqual([]);
      expect(received(builder)).toContain("The review passed. Follow your brief's delivery");
    } finally {
      repo.dispose();
    }
  });

  // Outside request #1748, the approved plan of INF-18611, part 1.
  it("a reviewer's note waits once its verdict on the version it was given is in, and not before or on a newer one", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, workspace, specs, opWakes } = setup(builder, {
        crewmates: [reviewer],
      });
      const noteWaits = () => {
        const facts = opWakes.at(-1)?.wake.facts;
        expect(facts?.kind).toBe("review-unstated");
        return mayWait(facts);
      };
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, builderId, BUILDER_REPORT);
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      await reportTurn(reviewer, reviewId, "Reading the change.");
      expect(noteWaits()).toBe(false);

      await supervisor.steer.steerCrewmate(reviewId, "review it");
      await tick();
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "The test is racy.", {
        code: "findings",
        findings: [RACY],
        risk: { level: "medium", why: "one line moves." },
      });
      await supervisor.steer.steerCrewmate(reviewId, "thanks");
      await tick();
      await reportTurn(reviewer, reviewId, "Standing by for the new head.");
      expect(noteWaits()).toBe(true);

      await supervisor.steer.steerCrewmate(reviewId, "read the new head");
      await tick();
      seedDelivery(tasks, reviewId, { headSha: HEAD.replace("0123", "4567") });
      await reportTurn(reviewer, reviewId, "Reading the new head.");
      expect(noteWaits()).toBe(false);
    } finally {
      repo.dispose();
    }
  });

  // INF-2672, the captain's direction A: "review the code first, prove once,
  // and the reviewer reads that proof once".
  it.each(["local-only", "direct-pr"] as const)(
    "a code pass preserves proof order and nudges a stopped proof builder (%s, F2/F3/F7)",
    async (delivery) => {
      const repo = gitRepo();
      const head = execFileSync("git", ["-C", repo.dir, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim();
      let now = Date.now();
      try {
        const builder = fakeCrewmate();
        const reviewer = fakeCrewmate();
        const reviewer2 = fakeCrewmate();
        const env = setup(builder, {
          now: () => now,
          routedModel: { provider: "openai-codex", id: "gpt-5.5" },
          crewmates: [reviewer, reviewer2],
        });
        const { supervisor, tasks, repos, ops, workspace, specs } = env;
        const { repo: view } = await repos.setup({
          kind: "adopt",
          path: repo.dir,
          name: repo.name,
        });
        repos.configure(view.id, { delivery });
        const { taskId: builderId } = await supervisor.intake.commission({
          title: "Fix the meter test",
          intent: intentOf("fix it"),
          repoId: view.id,
          shape: { rigor_ask: "reviewed" },
        });
        await tick();
        await reportTurn(builder, builderId, BUILDER_REPORT);
        vi.mocked(workspace.branchHead).mockResolvedValue(head);
        // The scenarios are planned before the first edit; nothing has run.
        const planned = noSurfaceProof(head);
        seedDelivery(tasks, builderId, {
          liveValidation: { ...planned, runs: [], reviews: [] },
        });
        const { taskId: reviewId } = await supervisor.intake.commission({
          title: "Review",
          intent: intentOf("fix it"),
          shape: { review_of: builderId },
        });
        await tick();
        expect(tasks.get(reviewId)?.delivery?.validationAssignment?.revision).toBe(0);
        const before = ops.length;
        await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "The code is clean.", {
          code: "clear",
          coverageReason: "The scenario set covers the captain's words.",
          verdict: "inconclusive",
          reason: "Proof runs after the code passes.",
        });
        expect(ops.slice(before)).toEqual([]);
        expect(tasks.get(reviewId)?.status).toBe("active");
        expect(received(builder)).toContain("Run live proof once after this code review");
        // F2/F3: an unchanged prose blocker takes the normal sort, and a retained
        // idle reader cannot hide a stopped builder from the one-clock ladder.
        const blocker = "The proof is blocked: the disposable launcher cannot start yet.";
        await reportTurn(builder, builderId, blocker);
        expect(ops.slice(before)).toEqual([expect.stringContaining(blocker)]);
        expect(env.sorts.at(-1)?.rule).toBe("stopped");
        expect(tasks.get(reviewId)?.activity).toBe("idle");
        const idleSince = tasks.get(builderId)?.idleSince;
        if (idleSince == null) throw new Error("The proof builder stopped at the host's clock.");
        now = idleSince + 10 * 60_000;
        supervisor.watch.reconcileIdle(now);
        await tick();
        expect(received(builder)).toContain(IDLE_NUDGE_TEXT);
        expect(env.sorts).toContainEqual({
          taskId: builderId,
          verdict: "routine",
          rule: "idle-nudge",
        });

        // The builder proves once at the passed version; the proof read follows.
        seedDelivery(tasks, builderId, {
          liveValidation: { ...planned, reviews: [] },
        });
        await reportTurn(
          builder,
          builderId,
          "The planned no-surface proof is recorded at the reviewed commit.",
        );
        await tick();
        const proofRead = reviewId;
        expect(tasks.get(proofRead)?.delivery?.passedHead).toBe(head);
        expect(received(reviewer)).toContain(
          `An earlier review already passed the code at this exact version, ${head}. Do not review the code again: this turn is the proof read.`,
        );
        const b2 = ops.length;
        await reviewTurn({ tasks, specs }, reviewer, 1, proofRead, "The proof holds.", {
          code: "clear",
        });
        expect(ops.slice(b2)).toEqual([]);
        expect(received(builder)).toContain("The review passed. Follow your brief's delivery");
      } finally {
        repo.dispose();
      }
    },
  );

  // Session audit finding E: exercise both directions through the real
  // supervisor and durable inbox, with committed files as the head readings.
  it.each([false, true])(
    "returns a repair and an unchanged dispute once each (declared result: %s, F2/F4)",
    async (withResult) => {
      const repo = gitRepo();
      try {
        const git = (...args: string[]) =>
          execFileSync("git", ["-C", repo.dir, ...args], { encoding: "utf8" }).trim();
        const builder = fakeCrewmate();
        const reviewer = fakeCrewmate();
        const { supervisor, tasks, repos, ops, workspace, specs, sorts } = setup(builder, {
          routedModel: { provider: "openai-codex", id: "gpt-5.5" },
          crewmates: [reviewer],
        });
        const { repo: view } = await repos.setup({
          kind: "adopt",
          path: repo.dir,
          name: repo.name,
        });
        repos.configure(view.id, { delivery: "direct-pr" });
        const { taskId } = await supervisor.intake.commission({
          title: "Keep merge approval while the batch runs",
          intent: intentOf("Keep the saved merge until its batch passes"),
          repoId: view.id,
        });
        await tick();
        await reportTurn(builder, taskId, "The merge approval now waits for the batch check.");
        const initial = git("rev-parse", "HEAD");
        vi.mocked(workspace.branchHead).mockResolvedValue(initial);
        const { taskId: reviewId } = await supervisor.intake.commission({
          title: "Review",
          intent: intentOf("Keep the saved merge until its batch passes"),
          shape: { review_of: taskId },
        });
        await tick();
        const before = ops.length;
        await reviewTurn(
          { tasks, specs },
          reviewer,
          1,
          reviewId,
          "The batch wait still wakes the first mate.",
          {
            code: "findings",
            findings: [
              {
                id: "F1",
                severity: "error",
                action: "auto-fix",
                text: "A healthy batch-only wait still sends a first mate wake.",
              },
            ],
          },
        );
        expect(received(builder)).toContain(
          "A healthy batch-only wait still sends a first mate wake.",
        );
        writeFileSync(
          join(repo.dir, "merge-wait.txt"),
          "The approved version waits for the batch check.\n",
        );
        git("add", "merge-wait.txt");
        git(
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@localhost",
          "commit",
          "-m",
          "fix: keep the batch wait quiet",
        );
        const repaired = git("rev-parse", "HEAD");
        vi.mocked(workspace.branchHead).mockResolvedValue(repaired);
        if (withResult)
          await specs[0]?.onReport?.("Committed the quiet wait for the saved merge.", undefined, {
            result: { repaired: true },
          });
        await reportTurn(builder, taskId, "Committed the quiet wait for the saved merge.");
        await tick();
        expect(tasks.get(reviewId)?.delivery?.headSha).toBe(repaired);
        expect(received(reviewer)).toContain("Committed the quiet wait for the saved merge.");
        const returns = () =>
          received(reviewer)
            .split("\n")
            .filter((line) => line.startsWith("Host handoff from"));
        expect(returns()).toHaveLength(1);
        // F4: extra declared work may wake the first mate, but never asks it to
        // repeat the re-review the host just delivered.
        if (withResult) {
          expect(sorts.at(-1)?.rule).not.toBe("review-reread");
          expect(ops.slice(before)).toHaveLength(1);
          expect(ops.at(-1)).toContain(REVIEW_NEW_HEAD_NEXT.returned);
        } else expect(ops.slice(before)).toEqual([]);
        await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "F1 still needs a repair.", {
          code: "findings",
          findings: [RACY],
        });
        const beforeDispute = ops.length;
        const dispute = "I dispute F1: the committed repair is unchanged and needs a decision.";
        await reportTurn(builder, taskId, dispute);
        await tick();
        // INF-9867: an unchanged dispute after findings is the builder's answer,
        // returned to the reviewer once per verdict at the same version, and
        // with nothing else declared it wakes no first mate.
        expect(returns()).toHaveLength(2);
        expect(received(reviewer)).toContain(dispute);
        expect(ops.slice(beforeDispute)).toEqual([]);
        // INF-8303 finding 1: a progress report naming a check-back while the
        // findings stand is the builder's own next look, so it wakes no one;
        // the same report through needs_firstmate still reaches the first mate.
        const beforeCheckBack = ops.length;
        const builderTurn = async (text: string) => {
          const turns = builder.promptCalls.length;
          await supervisor.steer.steerCrewmate(taskId, text);
          await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(turns + 1));
        };
        await builderTurn("Run the repair's tests again.");
        specs[0]?.onReport?.("The repair's tests run in the background.", undefined, {
          checkBack: { minutes: 20, waitingFor: "the repair's tests" },
        });
        await reportTurn(builder, taskId, "The repair's tests run in the background.");
        expect(ops.slice(beforeCheckBack)).toEqual([]);
        expect(sorts.at(-1)?.rule).toBe("still-moving");
        const ask = "Decide whether F1 needs the captain while the tests run";
        await builderTurn("Say what F1 asks of this task.");
        specs[0]?.onReport?.("F1 asks for a change outside this task.", undefined, {
          checkBack: { minutes: 20, waitingFor: "the repair's tests" },
          needsFirstmate: ask,
        });
        await reportTurn(builder, taskId, "F1 asks for a change outside this task.");
        expect(ops.slice(beforeCheckBack)).toContainEqual(expect.stringContaining(ask));
        expect(sorts.at(-1)?.rule).toBe("needs-firstmate");
        console.info(
          "Direct review handoff:",
          JSON.stringify({
            findings: received(builder)
              .split("\n")
              .filter((line) => line.includes("batch-only")),
            repairAssigned: tasks.get(reviewId)?.delivery?.headSha === repaired,
            returns: returns().length,
            disputedReportWakes: ops.length - beforeDispute,
          }),
        );
        // A typed request for a decision is not swallowed by routine routing:
        // the reviewer answers the returned dispute in the turn it started.
        expect(returns()).toHaveLength(2);
        const beforeDecision = ops.length;
        await specs[1]?.onReport?.("The review needs a decision before publishing.", undefined, {
          validation: typedReview(tasks, reviewId, { code: "clear" }),
          needsFirstmate: "Choose whether the new requirement belongs in this change",
        });
        await reportTurn(reviewer, reviewId, "The review needs a decision before publishing.");
        expect(ops.slice(beforeDecision)).toEqual([
          expect.stringContaining("Choose whether the new requirement belongs in this change"),
        ]);
        expect(tasks.get(reviewId)?.status).toBe("active");
        expect(received(builder)).not.toContain("The review passed. Follow your brief's delivery");
      } finally {
        repo.dispose();
      }
    },
  );
  // #2386: a review found something its builder should fix and also asked the
  // first mate for an unrelated follow-up; the verdict stayed on the record and
  // the builder sat idle. A clear review that asks for a decision stays held.
  it("hands on a verdict whose report also asks the first mate, and says when it holds a pass", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, ops, workspace, specs } = setup(builder, {
        routedModel: { provider: "openai-codex", id: "gpt-5.5" },
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, builderId, BUILDER_REPORT);
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      const ask = "File a follow-up: the meter page still names the old unit";
      /** The reviewer's report with a typed review and the ask; what the first mate heard of it. */
      const reviewWithAsk = async (text: string, input: Parameters<typeof typedReview>[2]) => {
        const before = ops.length;
        await specs[1]?.onReport?.(text, undefined, {
          validation: typedReview(tasks, reviewId, input),
          needsFirstmate: ask,
        });
        await reportTurn(reviewer, reviewId, text);
        await tick();
        return ops.slice(before);
      };

      const findings = await reviewWithAsk("The test is racy, and its copy says Later.", {
        code: "findings",
        findings: [
          RACY,
          { ...RACY, id: "F2", severity: "warning", text: "it says Later", action: "ask-user" },
        ],
      });
      expect(received(builder)).toContain("F1 error src/meter.test.ts:12 racy - auto-fix");
      expect(received(reviewer)).toContain("F2 warning src/meter.test.ts:12 it says Later");
      expect(findings).toEqual([expect.stringContaining(`It asks the first mate to act: ${ask}.`)]);
      expect(findings[0]).toContain("Its review's verdict at 0123456 is findings.");

      const blocked = await reviewWithAsk("No access to the branch.", { code: "blocked" });
      expect(blocked).toEqual([
        expect.stringContaining(`It asks the first mate to act: ${ask}.`),
        expect.stringContaining("with verdict blocked: No access to the branch."),
      ]);

      await supervisor.steer.steerCrewmate(reviewId, "review again");
      await tick();
      const clear = await reviewWithAsk("The code is clean.", { code: "clear" });
      expect(clear).toEqual([expect.stringContaining(`It asks the first mate to act: ${ask}.`)]);
      expect(clear[0]).toContain(
        "Its review passed at 0123456, and the host has not told the builder",
      );
      expect(received(builder)).not.toContain("The review passed. Follow your brief's delivery");
      expect(tasks.get(reviewId)?.status).toBe("active");
    } finally {
      repo.dispose();
    }
  });

  // INF-5142: on Nov 19 a builder on the Mac mini reported its fix while the
  // connection to that computer was cut; the read of its version for the
  // reviewer failed and the first mate had to recover the handoff. The
  // captain's words: "it shouldn't have required any user intervention".
  it("returns a fix whose builder's computer went mid-read once it is back, and tells the first mate only when it goes twice", async () => {
    const repo = gitRepo();
    try {
      const MINI = "875ece86-3e09-4c54-a108-15fafad9b31b";
      const WENT = "The connection to that computer went mid-request.";
      const FIXED = "fedcba9876543210fedcba9876543210fedcba98";
      const SECOND = "00112233445566778899aabbccddeeff00112233";
      const away = { now: false };
      const reading = { drops: 0, head: HEAD, reads: 0 };
      const machines = {
        computers: () => [MINI],
        nameOf: () => "the Mac mini",
        placeOf: () => ({ who: "the Mac mini", where: "on the Mac mini" }),
        ready: () => !away.now,
        folders: (device: string, id: string) => ({
          work: `/${device}/${id}/work`,
          sessions: `/${device}/${id}/sessions`,
          evidence: `/${device}/${id}/evidence`,
        }),
        // It names no checkout, as a computer older than that answer does.
        checkedOut: async () => null,
        // The read the connection's cut fails, as connection.ts raises it.
        revision: async () => {
          reading.reads++;
          if (reading.drops > 0) {
            reading.drops--;
            away.now = true;
            throw new DeviceOutOfReachError(WENT);
          }
          return { headSha: reading.head, changedFiles: ["src/meter.test.ts"] };
        },
        prepare: async () => ({ cwd: repo.dir, branch: "fm/review" }),
        bringBranchHome: async () => undefined,
        signInsOf: async () => null,
        served: async () => undefined,
        signInWait: () => undefined,
        accountOf: () => undefined,
        cutOffOf: () => undefined,
        servingAccount: () => undefined,
        takesCheckDeclarations: () => true,
      } as unknown as CrewMachines;
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, ops, workspace, specs } = setup(builder, {
        routedModel: { provider: "openai-codex", id: "gpt-5.5" },
        crewmates: [reviewer],
        machines,
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      await reportTurn(builder, builderId, BUILDER_REPORT);
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "F1 needs a repair.", {
        code: "findings",
        findings: [RACY],
      });
      // Both run on the Mac mini from here, where the review reads the builder's version.
      tasks.placement.setDevice(builderId, MINI);
      tasks.placement.setDevice(reviewId, MINI);
      const returns = () =>
        received(reviewer)
          .split("\n")
          .filter((line) => line.startsWith("Host handoff from"));
      const lostLines = () =>
        tasks
          .timeline(builderId)
          .filter((event) => event.text.includes("went out of reach while the fix was read"));

      // The connection goes as the fix is read: nothing for the first mate, and the fix waits.
      const before = ops.length;
      reading.drops = 1;
      reading.head = FIXED;
      await supervisor.steer.steerCrewmate(builderId, "Repair F1.");
      await tick();
      await reportTurn(builder, builderId, "Committed the flush repair for F1.");
      await tick();
      expect(ops.slice(before)).toEqual([]);
      expect(returns()).toHaveLength(0);
      expect(lostLines()).toHaveLength(1);
      expect(lostLines()[0]?.text).toContain("once the Mac mini is back");
      const readsAway = reading.reads;
      await supervisor.watch.sweepGates(Date.now());
      await tick();
      expect(reading.reads).toBe(readsAway);

      away.now = false;
      supervisor.placedCaughtUp([builderId, reviewId]);
      await vi.waitFor(() => expect(returns()).toHaveLength(1));
      expect(received(reviewer)).toContain("Committed the flush repair for F1.");
      expect(tasks.get(reviewId)?.delivery?.headSha).toBe(FIXED);
      expect(ops.slice(before)).toEqual([]);

      // Lost again on its retry: the first mate hears once, with the computer and the point.
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "F1 still needs a repair.", {
        code: "findings",
        findings: [RACY],
      });
      const beforeTwice = ops.length;
      reading.drops = 2;
      reading.head = SECOND;
      await supervisor.steer.steerCrewmate(builderId, "Repair F1 again.");
      await tick();
      await reportTurn(builder, builderId, "Committed a second flush repair.");
      await tick();
      expect(ops.slice(beforeTwice)).toEqual([]);
      away.now = false;
      supervisor.placedCaughtUp([builderId, reviewId]);
      await vi.waitFor(() => expect(ops.length).toBe(beforeTwice + 1));
      expect(ops.at(-1)).toContain(
        "The host could not return the fix to its reviewer: the Mac mini went out of reach twice while the fix was read for its reviewer",
      );
      expect(returns()).toHaveLength(1);
      const readsTold = reading.reads;
      await supervisor.watch.sweepGates(Date.now());
      await tick();
      expect(reading.reads).toBe(readsTold);
      expect(ops.length).toBe(beforeTwice + 1);
    } finally {
      repo.dispose();
    }
  });

  /**
   * A builder briefed on a Mac mini and the review of its change commissioned there, with
   * `attachments` when the captain's message that asked for it carries pictures and `words` as
   * the captain's. The Mac mini is reached as `state` says - away, listing a finding's wait,
   * unable to read the change, at `head` - and a restart's new conversation opens `fresh`.
   */
  async function reviewOnMini(
    repo: ReturnType<typeof gitRepo>,
    state: { away: boolean; lists: boolean; unread: boolean; head: string },
    attachments?: AttachmentRef[],
    words = "fix it",
  ) {
    const MINI = "875ece86-3e09-4c54-a108-15fafad9b31b";
    const reviewer = fakeCrewmate();
    // The conversation a restart opens.
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    let opens = 0;
    const there = {
      backend: "pi" as const,
      controlProfile: PI_CONTROL_PROFILE,
      open: async () => (opens++ === 0 ? reviewer : fresh),
    };
    const machines = {
      computers: () => [MINI],
      nameOf: () => "the Mac mini",
      placeOf: () => ({ who: "the Mac mini", where: "on the Mac mini" }),
      ready: () => !state.away,
      // It lists every change but a finding's wait, which it lists only while `state.lists`.
      listsChange: (_device: string, change: string) =>
        change !== "review-finding-waits-on" || state.lists,
      folders: (device: string, id: string) => ({
        work: `/${device}/${id}/work`,
        sessions: `/${device}/${id}/sessions`,
        evidence: `/${device}/${id}/evidence`,
      }),
      checkedOut: async () => null,
      revision: async () => {
        if (state.unread) throw new Error("The change could not be read there.");
        return { headSha: state.head, changedFiles: ["src/meter.test.ts"] };
      },
      prepare: async () => ({ cwd: repo.dir, branch: "fm/review" }),
      sourceFile: async (device: string, id: string, name: string) => `/${device}/${id}/${name}`,
      takesHandover: () => true,
      sourceRef: async (...args: unknown[]) => args.at(-1),
      workStatus: async () => ({ dirty: false, unlandedCommits: 0 }),
      install: async () => ({ outcome: "skipped", ms: 0 }),
      // The reviewer starts there, on that computer's own factory.
      factories: () => ({ pi: there, claude: { ...there, backend: "claude" as const } }),
      bringBranchHome: async () => undefined,
      signInsOf: async () => null,
      served: async () => undefined,
      signInWait: () => undefined,
      accountOf: () => undefined,
      cutOffOf: () => undefined,
      servingAccount: () => undefined,
      takesCheckDeclarations: () => true,
    } as unknown as CrewMachines;
    const builder = fakeCrewmate();
    const env = setup(builder, {
      routedModel: { provider: "openai-codex", id: "gpt-5.5" },
      machines,
    });
    const { supervisor, tasks, repos, workspace } = env;
    const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
    repos.configure(view.id, { delivery: "direct-pr" });
    const { taskId: builderId } = await supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
      repoId: view.id,
    });
    await tick();
    await reportTurn(builder, builderId, BUILDER_REPORT);
    vi.mocked(workspace.branchHead).mockResolvedValue(state.head);
    tasks.placement.setDevice(builderId, MINI);
    const { taskId: reviewId } = await supervisor.intake.commission({
      title: "Review",
      intent: intentOf(words),
      shape: { review_of: builderId },
    });
    // The captain's message that asked for the review, with its pictures.
    if (attachments) {
      tasks.capture.openAsk({ id: "ask-review", text: "review it with this", attachments });
      tasks.capture.attachAsk("ask-review", reviewId, "tool:spawn_crewmate");
    }
    tasks.placement.setDevice(reviewId, MINI);
    return { ...env, reviewer, fresh, builderId, reviewId };
  }

  // A review on a computer whose build cannot keep a finding's wait hears words that never name
  // it (docs/delivery-rigor.md, "A finding that waits on other work"). That computer's build can
  // change after the words were written: a first brief and a queued handoff are worded when they
  // are delivered, for the computer that takes them, also when the first turn cannot read the
  // change there, and a restart finds the brief's review section in either words.
  it.each([{ read: "reads the change" }, { read: "cannot read the change" }])(
    "words a review's first brief and queued card handoff for the computer that takes them, when its first turn $read",
    async ({ read }) => {
      const repo = gitRepo();
      try {
        // Briefed while the Mac mini keeps a finding's wait; its build drops it before the first turn.
        const state = { away: false, lists: true, unread: false, head: HEAD };
        const env = await reviewOnMini(repo, state);
        const { supervisor, tasks, workspace, specs, reviewer, fresh, builderId, reviewId } = env;
        const older = "cannot keep that wait in a review record";
        expect(tasks.get(reviewId)?.prompt).not.toContain(older);
        state.lists = false;
        state.unread = read === "cannot read the change";
        await tick();
        await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
        // The whole first prompt: the assignment once, in the older build's words alone.
        const first = reviewer.promptCalls.at(-1) ?? "";
        expect(first).toContain(`at head ${HEAD} - this repository`);
        expect(first.split(`at head ${HEAD} - this repository`)).toHaveLength(2);
        expect(first).toContain(older);
        expect(first).not.toContain("waitsOn");
        if (state.unread) return;

        // A card handoff queued while the Mac mini keeps waits, delivered once its build drops them.
        state.lists = true;
        state.away = true;
        await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "F2 is the captain's call.", {
          code: "findings",
          findings: [{ ...RACY, id: "F2", action: "ask-user" as const }],
        });
        await tick();
        // Each card handoff, through its rules' last words.
        const cards = () =>
          received(reviewer)
            .split("Host handoff from")
            .filter((text) => text.includes("Findings for the captain"))
            .map((text) => text.split("then stay idle.")[0]);
        expect(cards()).toEqual([]);
        state.lists = false;
        state.away = false;
        supervisor.placedCaughtUp([builderId, reviewId]);
        await vi.waitFor(() => expect(cards()).toHaveLength(1));
        expect(cards()[0]).toContain(`since this computer's Infinitary ${older}`);
        expect(cards()[0]).not.toContain("waitsOn");

        // A conversation past its limit restarts on the rest of that brief and the assignment at
        // the head there now, though the brief's review section is in the other build's words.
        const NEW = "89abcdef0123456789abcdef0123456789abcdef";
        state.head = NEW;
        vi.mocked(workspace.branchHead).mockResolvedValue(NEW);
        reviewer.emit({
          type: "turn_failed",
          taskId: reviewId,
          error: "This request exceeds the context window.",
          contextOverflow: true,
        });
        reviewer.emit({ type: "turn_end", taskId: reviewId });
        reviewer.finishPrompt();
        await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
        const restarted = fresh.promptCalls[0] ?? "";
        expect(restarted).toContain("Your conversation has restarted");
        expect(restarted).toContain(`at head ${NEW} - this repository`);
        expect(restarted).not.toContain(`at head ${HEAD} - this repository`);
      } finally {
        repo.dispose();
      }
    },
  );

  // A review brief that carries the captain's pictures rides its lane wrapped beside them. Its
  // first turn failed before the conversation read it, and the Mac mini's build dropped a
  // finding's wait before the retry, which cannot read the change there: the brief goes again in
  // the older build's words, its pictures with it. Once that conversation is past its limit, the
  // restart's words carry the brief, and the pictures go again alone. Only the brief's own rules
  // change: the captain's words quoting the newer rule reach both as the captain wrote them,
  // whole copies of the verdict rules and of the push condition among them, each with the
  // lines the brief writes beside it.
  it("words a review brief with the captain's pictures for the computer that takes it again", async () => {
    const repo = gitRepo();
    try {
      const state = { away: false, lists: true, unread: false, head: HEAD };
      const pictures = keepImages(randomUUID(), [{ ...pngImage, name: "meter.png" }]);
      const quote = `Hold the reviewer to this rule as written: ${PUSH_CONDITION_CONFIRM}`;
      const copied = pushConditionLine(undefined);
      // Another brief's verdict rules with the honor rules after them, and its live validation
      // rules with the push condition after them, as the captain pasted them.
      const sample = renderReviewBrief(intentOf("fix it"), "direct-pr", {
        builderTitle: "Fix the meter test",
        branch: "fm/task-meter",
        headSha: HEAD,
        changedFiles: [],
        builderReport: "Done.",
      }).split("\n");
      const verdictAt = sample.findIndex((line) => line.startsWith("Your verdict is the typed"));
      const pushAt = sample.indexOf(copied);
      const verdictRules = sample.slice(verdictAt, verdictAt + 3).join("\n");
      const pushRules = sample.slice(pushAt - 1, pushAt + 1).join("\n");
      expect(verdictRules).toContain("\n\nHonor the captain's latest decision: ");
      expect(pushRules).toMatch(/^Careful live validation: /);
      const copies = [quote, verdictRules, pushRules];
      const words = `fix it\n${copies.join("\n")}`;
      const env = await reviewOnMini(repo, state, pictures, words);
      const { supervisor, reviewer, fresh, reviewId } = env;
      await tick();
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
      const newer = reviewer.promptCalls[0] ?? "";
      expect(newer).toContain("waitsOn");
      // The captain's copy and the brief's own line are the same line.
      expect(newer.split(`\n${copied}\n`)).toHaveLength(3);
      expect(newer.split(PUSH_CONDITION_CONFIRM)).toHaveLength(4);
      expect(newer).toContain(words);
      // The captain's words taken out, whatever else names the rules.
      const unquoted = (text: string) => text.replace(words, "");
      expect(reviewer.promptImageCalls[0]).toEqual([pngImage]);
      reviewer.emit({ type: "turn_failed", taskId: reviewId, error: "Internal error" });
      reviewer.emit({ type: "turn_end", taskId: reviewId });
      reviewer.finishPrompt();
      await tick();

      state.lists = false;
      state.unread = true;
      await vi.advanceTimersByTimeAsync(16 * 60_000);
      await supervisor.watch.sweepInbox(Date.now());
      await tick();
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(2));
      // The whole retry: the brief once, in the older build's words, beside its picture.
      const older = "cannot keep that wait in a review record";
      const attached = "[attached: 1 picture: meter.png]";
      const computers = "\n\nThe captain's computers:";
      const [fold, ...served] = (reviewer.promptCalls[1] ?? "").split("\n\n");
      const retry = served.join("\n\n");
      expect(fold).toContain("folded into a summary");
      // Line by line, the retry is the brief with its picture named before the computers, and
      // only its own verdict and push condition lines reworded: the captain's copy stays.
      const before = newer.replace(computers, `\n\n${attached}${computers}`).split("\n");
      const after = retry.split("\n");
      expect(after).toHaveLength(before.length);
      const reworded = after.filter((line, index) => line !== before[index]);
      expect(reworded).toHaveLength(2);
      const [verdict, push] = reworded;
      expect(verdict).toMatch(/^Your verdict is the typed review record on /);
      expect(verdict).toContain(older);
      expect(push).toMatch(/^Push condition: /);
      expect(push).toContain("do not record that finding: hand it to the first mate");
      expect(reworded.join("\n")).not.toContain("waitsOn");
      expect(retry.split(words)).toHaveLength(2);
      for (const copy of copies) expect(retry.split(copy)).toHaveLength(2);
      expect(retry.split(`\n${copied}\n`)).toHaveLength(2);
      expect(unquoted(retry)).not.toContain("waitsOn");
      expect(retry.split(PUSH_CONDITION_CONFIRM)).toHaveLength(3);
      expect(retry.split(`at head ${HEAD} - this repository`)).toHaveLength(2);
      expect(retry.split(attached)).toHaveLength(2);
      expect(reviewer.promptImageCalls[1]).toEqual([pngImage]);

      reviewer.emit({
        type: "turn_failed",
        taskId: reviewId,
        error: "This request exceeds the context window.",
        contextOverflow: true,
      });
      reviewer.emit({ type: "turn_end", taskId: reviewId });
      reviewer.finishPrompt();
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      const restarted = fresh.promptCalls[0] ?? "";
      expect(restarted).toContain("Your conversation has restarted");
      expect(restarted).toContain(older);
      for (const line of reworded) expect(restarted.split(line)).toHaveLength(2);
      expect(restarted.split(words)).toHaveLength(2);
      for (const copy of copies) expect(restarted.split(copy)).toHaveLength(2);
      expect(restarted.split(`\n${copied}\n`)).toHaveLength(2);
      expect(unquoted(restarted)).not.toContain("waitsOn");
      expect(restarted.split(PUSH_CONDITION_CONFIRM)).toHaveLength(3);
      expect(restarted.split(`at head ${HEAD} - this repository`)).toHaveLength(2);
      expect(restarted.split(attached)).toHaveLength(2);
      expect(fresh.promptImageCalls[0]).toEqual([pngImage]);
    } finally {
      repo.dispose();
    }
  });

  // docs/routing.md: a review spawned behind the first mate's answer wakes it
  // with `asked` only when it started on another model than the one named (INF-5123).
  it("tells the first mate a review named a model for started on another (INF-5123)", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      // Routing chose the named model; the reviewer's session opened on another.
      const reviewer = fakeCrewmate({ model: { provider: "openai-codex", id: "gpt-5.4" } });
      const { supervisor, tasks, repos, workspace, ops } = setup(builder, {
        routedModel: { provider: "openai-codex", id: "gpt-5.5" },
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, taskId, BUILDER_REPORT);
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);

      const review = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("review it on gpt"),
        shape: { review_of: taskId, override_model_id: "gpt-5.5" },
      });
      expect(review.crewmate).toBe("starting");
      await review.started;
      expect(tasks.get(review.taskId)?.model).toBe("openai-codex/gpt-5.4");
      expect(ops.filter((line) => line.includes(`task ${review.taskId} `))).toEqual([
        renderWake({
          facts: {
            kind: "queued-started",
            task: { id: review.taskId, title: "Review: Fix the meter test" },
            model: { named: "gpt-5.5", took: "openai-codex/gpt-5.4", served: false },
            asked: true,
          },
        }),
      ]);
    } finally {
      repo.dispose();
    }
  });
});

describe("a review of plan-built work", () => {
  const HEAD = "0123456789abcdef0123456789abcdef01234567";

  it("serves the plan approval note in the plan section and Decided so far (INF-8032)", async () => {
    const repo = gitRepo();
    try {
      const planner = fakeCrewmate();
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const h = setup(planner, {
        crewmates: [builder, reviewer],
        classifier: {
          classify: async (input) =>
            input.title.startsWith("Plan")
              ? ({ kind: "research", source: "classifier:test", version: "kc1" } as const)
              : ({ kind: "implement", source: "classifier:test", version: "kc1" } as const),
        },
      });
      const { view } = await h.repos
        .setup({ kind: "adopt", path: repo.dir, name: repo.name })
        .then(({ repo: view }) => ({ view }));
      h.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: planId } = await h.supervisor.intake.commission({
        title: "Plan custom model prices",
        intent: { ...intentOf("plan custom prices"), constraints: [{ kind: "read-only" }] },
        repoId: view.id,
      });
      await tick();
      await bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec).run({
        title: "Plan: type a price for each custom model",
        body: '<p>Editing a name or price never re-runs the check.</p><fieldset data-inf-options-only><legend>Review</legend><label><input type="radio" name="careful" value="part-1" data-inf-recommended> Part 1</label></fieldset>',
        actions: [
          {
            id: "build",
            label: "Approve and build",
            follows: "Its author takes it from here.",
            default: true,
          },
          { id: "defer", label: "Save and defer", follows: "Its author takes it from here." },
        ],
      });
      h.specs.at(-1)?.onReport?.("The plan is on its card.");
      planner.emit({ type: "turn_end", taskId: planId });
      planner.finishPrompt();
      await tick();
      const card = h.cardStore.listOpen().find((entry) => entry.taskId === planId) as Card;
      const [marked] = cardNavigationParts(card.body ?? "");
      if (!marked) throw new Error("missing plan paragraph");
      h.supervisor.cardActions.act(card.id, "build", "chrome", {
        answers: [{ name: "careful", values: ["part-1"], labels: ["Part 1"], changed: true }],
        notes: [
          {
            start: marked.start,
            key: marked.key,
            kind: "paragraph",
            line: 1,
            excerpt: "Editing a name or price never re-runs the check.",
            comment: "Re-run the check only when the price changes.",
          },
        ],
      });
      await tick();
      const plan = h.tasks.get(planId);
      expect(plan?.status).toBe("done");

      const { taskId: builderId } = await h.supervisor.intake.commission({
        title: "Type a price for each custom model",
        intent: intentOf("build it"),
        repoId: view.id,
        shape: { basis: plan?.key ?? planId, rigor_ask: "reviewed" },
      });
      await tick();
      await bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec).run({
        title: "Display decimal precision",
        body: "<p>Display prices to two decimal places.</p>",
        actions: [
          {
            id: "keep",
            label: "Keep the setting",
            follows: "Its author takes it from here.",
            default: true,
          },
          { id: "change", label: "Change the setting", follows: "Its author takes it from here." },
        ],
      });
      await endTurn(builder, builderId);
      const builderCard = h.cardStore.listOpen().find((entry) => entry.taskId === builderId);
      const [price] = cardNavigationParts(builderCard?.body ?? "");
      if (!builderCard || !price) throw new Error("missing price precision choice");
      h.supervisor.cardActions.act(builderCard.id, "keep", "chrome", {
        answers: [],
        notes: [
          {
            start: price.start,
            key: price.key,
            kind: "paragraph",
            line: 1,
            excerpt: "Display prices to two decimal places.",
            comment: "Keep trailing zeroes visible.",
          },
        ],
      });
      await tick();
      await reportTurn(builder, builderId, "Built the price fields.");
      vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
      await h.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("build it"),
        shape: { review_of: builderId },
      });
      await tick();

      const brief = reviewer.promptCalls[0] ?? "";
      const builderKey = h.tasks.get(builderId)?.key;
      expect(brief).toContain(
        `${builderKey} is built on ${plan?.key} "Plan custom model prices". When it is a plan the captain approved`,
      );
      expect(brief).toMatch(/Its card, as the captain read it, is saved whole .*\n- .+\.html/);
      expect(brief).toContain('The captain closed it by choosing "Approve and build".');
      expect(brief).toContain(
        `- The captain chose "build" on ${plan?.key}'s card, the task this change is built on, "Plan: type a price for each custom model" (${card.id}), answering:`,
      );
      const note = 'the captain wrote: "Re-run the check only when the price changes."';
      const historyStart = brief.indexOf("Decided so far");
      const planStart = brief.indexOf(`${builderKey} is built on ${plan?.key}`);
      expect(historyStart).toBeGreaterThanOrEqual(0);
      expect(planStart).toBeGreaterThanOrEqual(0);
      expect(historyStart).toBeLessThan(planStart);
      const history = brief.slice(historyStart, planStart);
      expect(history).toContain(note);
      expect(history).toMatch(
        /The captain chose "keep" on card "Display decimal precision"[^\n]*\n {2}What the captain sent with that choice:\n {2}Pointed at:\n[^\n]*the captain wrote: "Keep trailing zeroes visible\."/,
      );
      expect(brief.slice(planStart)).toContain(note);
    } finally {
      repo.dispose();
    }
  });

  // Part 3: a finding whose recommended way is the plan as written goes to
  // the builder as a fix; the reviewer records it again at the same head.
  it("sends the builder a fix the reviewer settled after its first record at that head", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, workspace, specs } = setup(builder, {
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Type a price for each custom model",
        intent: intentOf("build it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, builderId, "Built the price fields.");
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("build it"),
        shape: { review_of: builderId },
      });
      await tick();
      expect(reviewer.promptCalls[0]).not.toContain("is built on");
      const zero = {
        id: "F1",
        severity: "error" as const,
        file: "src/prices.ts",
        line: 12,
        text: "a catalog price of zero counts as free",
        action: "auto-fix" as const,
      };
      const save = {
        id: "F2",
        severity: "warning" as const,
        file: "src/accounts.ts",
        line: 316,
        text: "every Save keeps earlier checks",
        action: "ask-user" as const,
      };
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "Two findings.", {
        code: "findings",
        findings: [zero, save],
        risk: { level: "medium", why: "Save changes." },
      });
      const received = () =>
        [...builder.promptCalls, ...vi.mocked(builder.steer).mock.calls.map(([text]) => text)].join(
          "\n",
        );
      expect(received()).toContain(
        "F1 error src/prices.ts:12 a catalog price of zero counts as free - auto-fix",
      );
      expect(received()).not.toContain("F2 warning");
      const settled = [
        { ...save, action: "auto-fix" as const },
        { ...save, id: "F3", line: 40, text: "a renamed model loses its price" },
      ];
      // #2120: F1 already went to the builder at this head, so a record
      // keeping it is refused, and the settled record leaves it out.
      await expect(
        (specs[1] as CrewmateSpec).onReport?.("The plan settles F2.", undefined, {
          validation: typedReview(tasks, reviewId, {
            code: "findings",
            findings: [zero, ...settled],
            risk: { level: "medium", why: "Save changes." },
          }),
        }),
      ).rejects.toThrow("Finding F1 already went to the builder as auto-fix");
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "The plan settles F2.", {
        code: "findings",
        findings: settled,
        risk: { level: "medium", why: "Save changes." },
      });
      expect(received()).toContain(
        "F2 warning src/accounts.ts:316 every Save keeps earlier checks - auto-fix",
      );
      expect(received()).not.toContain("F3 warning");
      expect(
        received().split(
          "F2 warning src/accounts.ts:316 every Save keeps earlier checks - auto-fix",
        ).length - 1,
      ).toBe(1);
      const handoffs = [
        ...reviewer.promptCalls,
        ...vi.mocked(reviewer.steer).mock.calls.map(([text]) => text),
      ].filter((text) =>
        text.includes(`Your review of "Type a price for each custom model" holds`),
      );
      expect(handoffs).toHaveLength(2);
      const last = handoffs.at(-1) ?? "";
      expect(last).toContain("holds a finding for the captain");
      expect(last).toContain(
        "F3 warning src/accounts.ts:40 a renamed model loses its price - ask-user",
      );
      expect(last.split("Decided so far")[0]).not.toContain("F2 warning");
    } finally {
      repo.dispose();
    }
  });
});
