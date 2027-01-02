import { expect, it } from "vitest";
import {
  approvalOf,
  branchOf,
  EXPORT,
  home,
  LEGEND,
  PARSER,
  REPO,
} from "../../../tests/helpers/ownBatchesHome";
import { HEAD, settleWorld, standingApproval, TASK } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { BatchesOptions } from "../batches/batches";
import { keptApprovalLine } from "./mergeAuthorization";
import { renderWake } from "./wakes";

// A fresh offer at the rebuilt head must re-enter the batch; a previous instruction is not a permanent hold.
it("admits the fresh project decision after the task was told to rebuild", async () => {
  const at = home();
  at.repos.recordBatch(REPO, {
    ...at.record(),
    rebuilds: [
      {
        taskId: LEGEND.id,
        head: PARSER.head,
        on: PARSER.head,
        branch: branchOf(PARSER),
        members: [{ taskId: PARSER.id, head: PARSER.head }],
        at: 2,
      },
    ],
  });
  at.approve(LEGEND, approvalOf(LEGEND, { issuer: "autonomy", questionHead: LEGEND.head }));
  await at.pass();
  expect([...at.record().line, ...(at.record().open?.members ?? [])].map((m) => m.head)).toContain(
    LEGEND.head,
  );
});

// The merge-offer rule binds even the project fallback to the offered commit.
it("a stopped version calls for a fresh offer rather than carrying approval", () => {
  const words = renderWake({
    facts: {
      kind: "kept-merge-stopped",
      issuer: "autonomy",
      head: LEGEND.head,
      wait: "repair",
      place: "GitHub",
      text: "Branch advanced",
      exactOffer: true,
    },
  });
  expect(words).toContain("new merge offer");
  expect(words).not.toContain("impact none");
});

// The same exact-head rule reaches both batch recovery wakes, not just the merge gate.
it("enqueues fresh-offer guidance for a rebuild and a sent-back project decision", async () => {
  const at = home();
  at.approve(PARSER);
  at.approve(EXPORT, approvalOf(EXPORT, { issuer: "autonomy", questionHead: EXPORT.head }));
  await at.pass();
  at.approve(LEGEND, approvalOf(LEGEND, { issuer: "autonomy", questionHead: LEGEND.head }));
  const open = at.record().open!;
  const { rebuild } = (at.batches() as unknown as { options: BatchesOptions }).options;
  rebuild?.({
    change: { taskId: LEGEND.id, head: LEGEND.head },
    reason: "Clashes with the date parser",
    told: {
      taskId: LEGEND.id,
      head: LEGEND.head,
      branch: open.branch,
      on: open.head,
      members: open.members.map(({ taskId, head }) => ({ taskId, head })),
      at: 2,
    },
    open,
    carries: open.members.map(({ taskId, title }) => ({ taskId, title })),
  });
  at.forge.report([{ name: "integration", state: "failure" }]);
  await at.pass();
  await at.batches().answer(REPO, {
    action: "send-back",
    head: open.head,
    changes: [{ taskId: EXPORT.id, reason: "The exported date loses its time zone" }],
  });
  for (const [kind, change] of [
    ["batch-rebuild", LEGEND],
    ["batch-sent-back", EXPORT],
  ] as const) {
    const wake = at.heard.steered.find(
      (e) => e.taskId === change.id && e.wake.facts.kind === kind,
    )?.wake;
    expect(wake?.facts).toMatchObject({ kind, head: change.head, exactOffer: true });
    const words = renderWake(wake!);
    expect(words).toContain("new merge offer");
    expect(words).not.toContain("impact none");
  }
});

// The captain's re-offer choice keeps an approval waiting without spending it while the revised card is read.
it("keeps a direction approval during the recheck and invalidates it once its grant is gone", async () => {
  const direction = {
    id: "d-meter",
    revision: 1,
    words: "Merge meter-only changes",
    head: HEAD,
    row: 2,
    cardId: "card-done",
  };
  let checking = true;
  const world = settleWorld({ mergeDecision: () => (checking ? "checking" : undefined) });
  seedDelivery(world.tasks, TASK, {
    mergeAuthorization: standingApproval({ issuer: "direction", direction }),
  });
  await world.kept.runMergeAuthorization(TASK);
  expect(world.tasks.get(TASK)?.delivery?.mergeAuthorization?.status).toBe("standing");
  checking = false;
  await world.kept.runMergeAuthorization(TASK);
  expect(world.tasks.get(TASK)?.delivery?.mergeAuthorization?.status).toBe("invalidated");
  expect(world.log.filter((line) => line.startsWith("merge:"))).toEqual([]);
});

it("retains the green batch during a recheck and sends only after its answer", async () => {
  let checking = false;
  const at = home(undefined, { mergeDecision: () => (checking ? "checking" : undefined) });
  at.approve(PARSER, approvalOf(PARSER, { issuer: "autonomy", questionHead: PARSER.head }));
  await at.pass();
  const head = at.record().open!.head;
  checking = true;
  at.forge.report([{ name: "integration", state: "success" }], "clean");
  await at.pass();
  expect(at.record().open?.head).toBe(head);
  expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toEqual([]);
  checking = false;
  await at.pass();
  expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toHaveLength(1);
});

// The same approval row becomes readable again after two passes. Neither
// pass may drop the change, merge it early or start a second recheck.
it("keeps the change in its batch during a single recheck of its direction approval", async () => {
  const direction = {
    id: "d-meter",
    revision: 1,
    words: "Merge meter-only changes",
    head: PARSER.head,
    row: 2,
    cardId: "card-done",
  };
  let row: number | undefined = 2;
  const answer = { head: PARSER.head, version: "merge1", stateSha: "", contextSha: "" };
  const at = home(undefined, {
    mergeDecision: () =>
      row === undefined ? undefined : { ...answer, row, choice: "merge:d:d-meter" },
  });
  at.approve(PARSER, approvalOf(PARSER, { issuer: "direction", direction }));
  await at.pass();
  const head = at.record().open?.head;
  expect(head).toBeDefined();
  at.forge.report([{ name: "integration", state: "success" }], "clean");
  row = undefined;
  await at.pass();
  await at.pass();
  expect(at.members()).toEqual([PARSER.id]);
  expect(at.record().open?.head).toBe(head);
  expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toEqual([]);
  expect(at.heard.ran).toEqual([PARSER.id]);
  row = 2;
  await at.pass();
  expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toHaveLength(1);
});

it.each(["scope", "author"])(
  "leaves only the waiting change out after 30 minutes: %s",
  async (kind) => {
    let checking = false;
    const at = home(undefined, {
      mergeDecision: () => (checking && kind === "scope" ? "checking" : undefined),
    });
    at.approve(PARSER, approvalOf(PARSER, { issuer: "autonomy", questionHead: PARSER.head }));
    at.approve(EXPORT);
    await at.pass();
    checking = true;
    if (kind === "author")
      at.approvals.patchStanding(PARSER.id, {
        reassess: { id: "q1", basis: "current", row: 1, reason: "Account changed" },
      });
    at.forge.report([{ name: "checks", state: "success" }], "clean");
    await at.pass();
    const key = at.tasks.get(PARSER.id)?.key;
    expect(key).toBeTruthy();
    expect(at.record().open?.waits).toEqual([
      { taskId: PARSER.id, since: expect.any(Number), approval: true },
    ]);
    expect(at.batches().status(REPO, EXPORT.id, EXPORT.head)?.words).toContain(`waits for ${key}`);
    const standing = () => {
      const kept = at.tasks.get(PARSER.id)?.delivery?.mergeAuthorization;
      if (!kept) throw new Error("Missing parser approval");
      return kept;
    };
    if (kind === "author")
      expect(keptApprovalLine(standing())).toContain("waits for your recommendation");
    at.advance(29 * 60_000);
    await at.pass();
    expect(at.members()).toEqual([PARSER.id, EXPORT.id]);
    expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toEqual([]);
    at.advance(2 * 60_000);
    await at.pass();
    expect(at.record().receipts.map((r) => r.taskId)).toEqual([EXPORT.id]);
    expect(standing().status).toBe("standing");
  },
);
