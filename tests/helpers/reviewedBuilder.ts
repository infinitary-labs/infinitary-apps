/**
 * A Careful builder whose open review returned a finding at its committed
 * head, on a real project folder, for the tests of what the builder's later
 * reports return to its reviewer (`reviews.answerReturn.test.ts`) and of a
 * finding that waits on another task's work (`reviews.findingWaits.test.ts`).
 * It drives real git, so a test file that uses it is an integration test.
 */
import { execFileSync } from "node:child_process";
import type { ValidationScenario } from "@shared/liveValidation";
import type { ReviewFinding } from "@shared/rigor";
import { expect, vi } from "vitest";
import type { CrewmateSpec } from "../../src/core/orchestrator/crewSession";
import { fixFindings } from "../../src/core/orchestrator/repeatedFixes";
import { REVIEW_HANDOFF_NEXT } from "../../src/core/orchestrator/reportWakes";
import { CLOSE_CARD_TOOL, EMIT_CARD_TOOL } from "../../src/core/pi/cardTool";
import { bindTool } from "../../src/core/session/tools";
import {
  fakeCrewmate,
  intentOf,
  reportTurn,
  reviewTurn,
  setup,
  tick,
  typedReview,
} from "./crewHarness";
import { gitRepo } from "./crewHarnessGit";

/** The review's finding, whose fix is another task's coordination. */
export const F1 = {
  id: "F1",
  severity: "warning" as const,
  file: "src/core/orchestrator/batchRepair.ts",
  line: 214,
  text: "The held batch's coordination with the other repair belongs to the first mate, not this change.",
  action: "auto-fix" as const,
};
// A finding for the captain, which the reviewer puts on its card in a turn
// of its own after the verdict.
export const ASK = {
  id: "F2",
  severity: "warning" as const,
  file: "src/core/orchestrator/batchRepair.ts",
  line: 230,
  text: "Whether the held batch waits for the other repair is the captain's call.",
  action: "ask-user" as const,
};

// The scenario a builder's validation plan names and its effect proves.
export const SCENARIO: ValidationScenario = {
  id: "held-batch-repair",
  source: "Repair the held batch",
  importance: "required",
  action: "Push the repair set to a temporary branch and read its checks.",
  expected: "The batch's checks pass with the repair set.",
  adverse: "A fix left out of the set fails the batch again.",
  environment: "The project's own checks on a temporary branch.",
  signal: "Every check on the temporary branch passed.",
  boundary: "The project's CI",
};

export type Event =
  | "call"
  | "ask"
  | "closing"
  | "checkBack"
  | "checkBackAsk"
  | "validationCheckBack"
  | "newFinding"
  | "sameFinding";
type Verdict = Extract<Event, "newFinding" | "sameFinding">;

/** A Careful builder whose open review returned F1 at its committed head. */
export async function reviewedBuilder(options: { card?: boolean; ask?: boolean } = {}) {
  const repo = gitRepo();
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate();
  // A background job of the builder's, as the job registry reports it.
  const job = { running: false };
  const env = setup(builder, {
    routedModel: { provider: "openai-codex", id: "gpt-5.5" },
    crewmates: [reviewer],
    hasRunningJobs: () => job.running,
  });
  const { supervisor, tasks, repos, workspace, specs } = env;
  const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
  repos.configure(view.id, { delivery: "direct-pr" });
  const { taskId } = await supervisor.intake.commission({
    title: "Keep a held batch's fixes in one repair set",
    intent: intentOf("Repair the held batch"),
    repoId: view.id,
    shape: { rigor_ask: "reviewed" },
  });
  await tick();
  await reportTurn(builder, taskId, "The repair set is committed.");
  const head = execFileSync("git", ["-C", repo.dir, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  vi.mocked(workspace.branchHead).mockResolvedValue(head);
  const { taskId: reviewId } = await supervisor.intake.commission({
    title: "Review",
    intent: intentOf("Repair the held batch"),
    shape: { review_of: taskId },
  });
  await tick();
  // The reviewer's own Review finding card, put up in its verdict's turn.
  if (options.card)
    await bindTool(EMIT_CARD_TOOL, specs[1] as CrewmateSpec).run({
      title: "Review of the repair set",
      body: "<p>Who coordinates the other repair?</p>",
      actions: [
        {
          id: "first-mate",
          label: "The first mate",
          follows: "Its author takes it from here.",
          default: true,
        },
        { id: "builder", label: "This change", follows: "Its author takes it from here." },
      ],
    });
  await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "F1 needs a hand-over.", {
    code: "findings",
    findings: options.ask ? [F1, ASK] : [F1],
  });
  const handoffs = (crew: ReturnType<typeof fakeCrewmate>, stage: string) =>
    [...crew.promptCalls, ...vi.mocked(crew.steer).mock.calls.map(([text]) => text)].filter(
      (text) => text.startsWith("Host handoff from") && text.includes(stage),
    );
  const builderTurn = async () => {
    const turns = builder.promptCalls.length;
    await supervisor.steer.steerCrewmate(taskId, "Say where F1 stands.");
    await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(turns + 1));
  };
  // A fix handoff starts the builder's turn; a later report needs a turn of its own.
  let inTurn = true;
  /** One builder report of the given kind, ending its turn; a call may name what its task waits on. */
  const builderReports = async (
    kind: Exclude<Event, Verdict>,
    text: string,
    waitsOn?: string[],
  ) => {
    if (!inTurn) await builderTurn();
    inTurn = false;
    if (kind === "call")
      await specs[0]?.onReport?.(text, undefined, waitsOn ? { waitsOn } : undefined);
    if (kind === "ask") await specs[0]?.onReport?.(text, undefined, { needsFirstmate: text });
    if (kind === "checkBack" || kind === "checkBackAsk")
      await specs[0]?.onReport?.(text, undefined, {
        checkBack: { minutes: 20, waitingFor: "the other repair's checks" },
        ...(kind === "checkBackAsk" ? { needsFirstmate: text } : {}),
      });
    if (kind === "validationCheckBack")
      await specs[0]?.onReport?.(text, undefined, {
        validation: {
          kind: "plan",
          previousRevision: tasks.get(taskId)?.delivery?.liveValidation?.scenarioRevision ?? 0,
          reason: "The repair set is proved on the project's checks.",
          scenarios: [SCENARIO],
        },
        checkBack: { minutes: 20, waitingFor: "the batch's checks on the temporary branch" },
      });
    await reportTurn(builder, taskId, text);
    await tick();
  };
  /**
   * The reviewer's findings verdict on a returned answer, starting the
   * builder's turn when a fix, or the word of a finding that waits on other
   * work, goes to it.
   */
  const reverdict = async (findings: ReviewFinding[]) => {
    const turns = builder.promptCalls.length;
    await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "The answer leaves a finding.", {
      code: "findings",
      findings,
    });
    if (fixFindings(findings).length > 0 || builder.promptCalls.length > turns) inTurn = true;
  };
  /** The reviewer's typed review of the same findings, as its report tool takes it. */
  const recordReview = (findings: ReviewFinding[]) =>
    (specs[1] as CrewmateSpec).onReport?.("The answer leaves a finding.", undefined, {
      validation: typedReview(tasks, reviewId, { code: "findings", findings }),
    });
  return {
    ...env,
    repo,
    head,
    taskId,
    reviewId,
    reviewer,
    builder,
    rereads: () => handoffs(reviewer, REVIEW_HANDOFF_NEXT.reread),
    fixes: () => handoffs(builder, "Auto-fix findings"),
    /** What the builder heard of findings that wait on other work. */
    waits: () =>
      [...builder.promptCalls, ...vi.mocked(builder.steer).mock.calls.map(([text]) => text)].filter(
        (text) => text.startsWith("Your review "),
      ),
    asks: () => handoffs(reviewer, "Findings for the captain"),
    builderReports,
    reverdict,
    recordReview,
    job,
    /** The builder's completion card, which puts the merge to the captain. */
    showMergeCard: async () => {
      await bindTool(EMIT_CARD_TOOL, specs[0] as CrewmateSpec).run({
        title: "The repair set merges at the reviewed version",
        body: `<h3>Why</h3><p>The held batch needs one repair set.</p><h3>What changed</h3><p>The fixes travel together.</p><h3>Before</h3><p>Each fix went alone.</p><h3>After</h3><p>One set carries them.</p><p data-inf-no-picture>Nothing on screen changes.</p>`,
        actions: [{ id: "merge", default: true, effect: { kind: "merge", after: "close" } }],
        risk: Object.fromEntries(
          ["blast", "behavior", "undo", "evidence", "sensitivity", "novelty", "deps"].map(
            (dimension) => [dimension, { level: "low", why: "One repair file." }],
          ),
        ),
        required_actions: [],
      });
    },
    closeReviewCard: async () => {
      const card = env.cardStore.listOpen().find((entry) => entry.taskId === reviewId);
      if (!card) throw new Error("no review card is up");
      await bindTool(CLOSE_CARD_TOOL, specs[1] as CrewmateSpec).run({ card_id: card.id });
      await tick();
    },
  };
}

/** A new commit on the builder's branch, as its working copy reads it. */
export async function commit(env: Awaited<ReturnType<typeof reviewedBuilder>>, message: string) {
  execFileSync("git", [
    "-C",
    env.repo.dir,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "--allow-empty",
    "-m",
    message,
  ]);
  const head = execFileSync("git", ["-C", env.repo.dir, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  vi.mocked(env.workspace.branchHead).mockResolvedValue(head);
  return head;
}
