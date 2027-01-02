import { BATCH_STATUS_WORDS, type BatchChange } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import { failed, passed, REPO, setup } from "../../../tests/helpers/batchesHarness";
import { reconcileCurrentApprovals } from "./heldAnswers";

// Intent: a held member whose approval ended while its batch was held (INF-9435 approved plan
// part 2, absorbing INF-5323), and what outside request #1514 found that stop left unsaid.
// The project and its host are `batchesHarness.ts`; the held batch is `batches.held.test.ts`'s,
// two changes whose checks failed.

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "fm/task-parser",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};
const EXPORT: BatchChange = {
  taskId: "t-export",
  branch: "fm/task-export",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  title: "feat(export): add a CSV export",
  body: "- A report exports as CSV.",
  at: 2_000,
};

/** A repair's own change, declared the held batch's fix. */
const FIX: BatchChange = {
  taskId: "t-fix",
  branch: "fm/task-fix",
  head: "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
  title: "fix(export): read dates through the parser's new form",
  body: "- The export reads dates as the parser now writes them.",
  at: 7_000,
};

/** A change that waits for the next batch. */
const LATER: BatchChange = {
  ...FIX,
  ...{ taskId: "t-later", branch: "fm/task-later", at: 8_000 },
  head: "4d3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2",
};

/** Two approved changes combined as pull request #31, held on failed checks. */
async function heldBatch() {
  const home = setup();
  home.approve(PARSER);
  home.approve(EXPORT);
  await home.pass();
  home.host.report([passed("build"), failed("unit-tests"), failed("lint")]);
  await home.pass();
  return home;
}

describe("a held batch whose member's approval ended", () => {
  // Intent: INF-9435 approved plan part 2 (absorbs INF-5323): a member whose approval ended
  // while held pushes nothing, keeps the batch held, records the refusal and wakes once.
  it("pushes nothing, stays held, and wakes once when a held member's approval ends", async () => {
    const home = await heldBatch();
    const held = home.open();
    const pushesBefore = home.heard.pushes.length;

    home.approvals.delete(EXPORT.taskId);
    await home.pass();
    await home.pass();

    expect(home.heard.pushes).toHaveLength(pushesBefore);
    expect(home.open().head).toBe(held.head);
    expect(home.open().hold?.head).toBe(held.head);
    expect(
      home.record().repairSet?.members.find((m) => m.taskId === EXPORT.taskId)?.refusal,
    ).toMatchObject({
      head: EXPORT.head,
      reason: "its approval ended while the batch was held",
    });
    expect(home.batches.status(REPO, EXPORT.taskId, EXPORT.head)).toMatchObject({
      kind: "failed",
      words: BATCH_STATUS_WORDS.refused("its approval ended while the batch was held"),
    });
    expect(home.heard.repairRefused).toEqual([
      {
        kind: "member",
        taskId: EXPORT.taskId,
        head: EXPORT.head,
        reason: "its approval ended while the batch was held",
      },
    ]);

    // Sending that member back clears its refusal and combines the remaining member.
    expect(
      await home.batches.answer(REPO, {
        action: "send-back",
        head: held.head,
        changes: [{ taskId: EXPORT.taskId, reason: "its approval ended" }],
      }),
    ).toBeUndefined();
    expect(home.members()).toEqual(["t-parser"]);
    expect(home.open().hold).toBeUndefined();
  });

  // Intent: docs/forge.md, "A held batch": when a held member's approval ended, nothing is pushed
  // and the batch stays held at its version, a push cut before that approval ended included.
  it.each(["ended", "was carried to a newer version"])(
    "sends no cut push again once a held member's approval %s",
    async (how) => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      const home = await heldBatch();
      const held = home.open();
      const pushes = home.heard.pushes.length;
      home.cutPushes("lost", "lost");
      const retried = home.batches.answer(REPO, { action: "try-again", head: held.head });
      await expect(retried).rejects.toThrow();
      expect(home.record().pushing).toBeDefined();

      const newer = "e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70819";
      if (how === "ended") home.approvals.delete(EXPORT.taskId);
      else {
        home.approvals.set(EXPORT.taskId, newer);
        home.repairs.set(`${EXPORT.taskId}:${EXPORT.head}`, newer);
      }
      await home.pass();
      expect(home.heard.pushes).toHaveLength(pushes);
      expect(home.record().pushing).toBeUndefined();
      expect(home.open()).toMatchObject({ head: held.head, hold: { head: held.head } });
      const member = home.record().repairSet?.members.find((m) => m.taskId === EXPORT.taskId);
      expect(member?.refusal?.head).toBe(EXPORT.head);
      warned.mockRestore();
    },
  );

  // Intent: outside request #1514, as INF-13559 reproduced it, and docs/principles.md, "A
  // refusal carries what passes": Try again while a held member's approval ended pushes nothing,
  // so it answers in words naming that change, the held version and what lets the batch go on.
  it("refuses Try again in words while a held member's approval ended", async () => {
    const home = await heldBatch();
    const held = home.open();
    home.approvals.delete(EXPORT.taskId);
    await home.pass();
    const pushes = home.heard.pushes.length;
    const notes = home.heard.notes.length;
    const words = `#31 was not combined again and nothing was pushed, because the approval of ${EXPORT.title} ended while the batch was held at ${held.head.slice(0, 7)}. Approve ${EXPORT.title} again at that version, or send back the change whose approval ended; a version approved later waits in line for the next batch.`;

    expect(await home.batches.answer(REPO, { action: "try-again", head: held.head })).toBe(words);
    // Settings asks the same answer, and its request fails with the same words.
    await expect(
      home.batches.answerOrThrow(REPO, { action: "try-again", head: held.head }),
    ).rejects.toThrow(words);
    expect(home.heard.pushes).toHaveLength(pushes);
    expect(home.heard.notes).toHaveLength(notes);
    expect(home.open()).toMatchObject({ head: held.head, hold: { head: held.head } });
  });

  // Intent: outside request #1514, as INF-13559 reproduced it: a task recorded as the held
  // batch's repair after a member's approval ended hears that refusal once, and only it.
  it("tells a repair recorded after a held member's approval ended once", async () => {
    const home = await heldBatch();
    home.approvals.delete(EXPORT.taskId);
    await home.pass();
    const refusal = {
      kind: "member",
      taskId: EXPORT.taskId,
      head: EXPORT.head,
      reason: "its approval ended while the batch was held",
    };
    expect(home.heard.repairRefused).toEqual([refusal]);

    expect(await home.batches.declareFix(REPO, FIX.taskId, FIX.head)).toBeUndefined();
    expect(home.batches.markRepair(REPO, FIX.taskId)).toBeUndefined();
    await home.pass();
    expect(home.heard.repairRefused).toEqual([
      refusal,
      { ...refusal, repairOnly: true, repair: FIX.taskId },
    ]);
  });

  // Intent: the same rule for a repair filed while a pass runs (INF-19750), with a Pause the same
  // pass carries out: the press leaves the waiting filing in place, so the repair still hears it.
  it("tells a repair filed while a pass runs once, a Pause carried out meanwhile", async () => {
    const home = await heldBatch();
    home.approvals.delete(EXPORT.taskId);
    await home.pass();
    await home.duringPass(() => {
      expect(home.batches.markRepair(REPO, FIX.taskId)).toBeUndefined();
      void home.batches.control(REPO, { control: "pause" });
    });
    await home.pass();

    expect(home.record().paused).toBeDefined();
    expect(home.heard.repairRefused.filter((told) => told.repairOnly)).toEqual([
      {
        kind: "member",
        taskId: EXPORT.taskId,
        head: EXPORT.head,
        reason: "its approval ended while the batch was held",
        repairOnly: true,
        repair: FIX.taskId,
      },
    ]);
  });

  // Intent: the same rule for the answers that follow: the batch's repair heard the refusal as it
  // was recorded, so its rerun that passed and its send-back of another change do not repeat it.
  it("does not tell the batch's repair again when it answers the hold", async () => {
    const home = await heldBatch();
    const held = home.open();
    expect(home.batches.markRepair(REPO, FIX.taskId)).toBeUndefined();
    home.approvals.delete(EXPORT.taskId);
    await home.pass();
    const heard = [
      {
        kind: "member",
        taskId: EXPORT.taskId,
        head: EXPORT.head,
        reason: "its approval ended while the batch was held",
      },
    ];
    expect(home.heard.repairRefused).toEqual(heard);

    expect(
      await home.batches.declarePassed(REPO, held.head, undefined, FIX.taskId),
    ).toBeUndefined();
    expect(home.heard.repairRefused).toEqual(heard);

    expect(
      await home.batches.answer(
        REPO,
        {
          action: "send-back",
          head: held.head,
          changes: [{ taskId: PARSER.taskId, reason: "its date test fails" }],
        },
        undefined,
        FIX.taskId,
      ),
    ).toBeUndefined();
    expect(home.heard.repairRefused).toEqual(heard);
  });

  // Intent: outside request #1514, as INF-13559 reproduced it: a held batch that closes once its
  // changes were sent back keeps naming them among the batches that ended (Last day).
  it("keeps the changes sent back on the entry of a batch that closed with nothing left", async () => {
    const home = await heldBatch();
    const held = home.open();
    expect(
      await home.batches.answer(REPO, {
        action: "send-back",
        head: held.head,
        changes: [
          { taskId: PARSER.taskId, reason: "its date test fails" },
          { taskId: EXPORT.taskId, reason: "its export test fails" },
        ],
      }),
    ).toBeUndefined();
    expect(home.record().open).toBeUndefined();
    expect(home.record().finished?.at(-1)).toMatchObject({
      number: 31,
      outcome: "closed",
      members: [
        { taskId: PARSER.taskId, title: PARSER.title },
        { taskId: EXPORT.taskId, title: EXPORT.title },
      ],
    });
  });
});

// Intent: INF-25861's approved plan: "every approved waiting change is in the branch, being added,
// or named with why it is out", and INF-25832: a repaired version its approval carries to joins
// "once its checks pass" with "no press".
describe("a waiting change whose approval was carried to a newer version", () => {
  const REPAIRED = { ...EXPORT, head: "e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70819", at: 9_000 };
  const NEWER = { ...REPAIRED, head: "f708192a3b4c5d6e7f8091a2b3c4d5e6f7081920" };
  const carry = (home: ReturnType<typeof setup>, from = EXPORT, to = REPAIRED) => {
    home.approvals.set(EXPORT.taskId, to.head);
    home.repairs.set(`${EXPORT.taskId}:${from.head}`, to.head);
  };
  const waiting = (home: ReturnType<typeof setup>) => home.record().line.map(({ head }) => head);

  it("keeps its place, goes out at neither version, and joins the next batch at the newer one", async () => {
    const home = setup();
    await home.batches.control(REPO, { control: "pause" });
    await home.approve(PARSER);
    await home.approve(EXPORT);
    carry(home);
    await home.pass();
    expect(home.place(EXPORT)).toMatchObject({ state: "waiting" });

    await home.batches.control(REPO, { control: "resume" });
    await home.pass();
    expect(home.members()).toEqual([PARSER.taskId]);
    expect(waiting(home)).toEqual([EXPORT.head]);
    expect(home.record().leftOut).toEqual([]);

    // Its crewmate confirms the story at the newer version before those checks pass.
    await home.confirm(REPAIRED);
    expect(waiting(home)).toEqual([EXPORT.head]);

    await home.batches.enqueue(REPO, REPAIRED);
    expect(waiting(home)).toEqual([REPAIRED.head]);
  });

  it("leaves the line once that approval ends too", async () => {
    const home = setup();
    await home.batches.control(REPO, { control: "pause" });
    await home.approve(EXPORT);
    carry(home);
    await home.pass();
    home.approvals.delete(EXPORT.taskId);
    await home.pass();
    expect(home.record().line).toEqual([]);
  });

  it("holds no open batch that carries the earlier version", async () => {
    const home = setup();
    home.approve(PARSER);
    home.approve(EXPORT);
    await home.pass();
    expect(home.members()).toEqual([PARSER.taskId, EXPORT.taskId]);
    carry(home);
    await home.pass();
    expect(home.members()).toEqual([PARSER.taskId]);
    // That batch goes on without it, and it waits there for its newer version.
    expect(waiting(home)).toEqual([EXPORT.head]);
  });

  // Intent: docs/forge.md, "A push that is cut": a kept push is forgotten "once it no longer
  // stands for the line", and "Only approved work merges".
  it("opens no batch from a cut push that carries the earlier version", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = setup();
    home.cutPushes("lost", "lost");
    home.approve(PARSER);
    home.approve(EXPORT);
    await home.pass();
    expect(home.record().pushing?.members).toHaveLength(2);
    carry(home);
    await home.pass();
    expect(home.members()).toEqual([PARSER.taskId]);
    expect(waiting(home)).toEqual([EXPORT.head]);
    expect(home.heard.pushes).toHaveLength(1);
    warned.mockRestore();
  });

  it.each(["failed checks", "a rule of the host"])(
    "keeps its place beside a batch held by %s that carries an earlier version",
    async (held) => {
      const home = held === "failed checks" ? await heldBatch() : setup();
      if (held !== "failed checks") {
        home.approve(PARSER);
        home.approve(EXPORT);
        await home.pass();
        home.host.report([passed("build")]);
        home.host.ready("blocked");
        await home.pass();
      }
      expect(home.open().hold).toBeDefined();
      home.approve(REPAIRED);
      await home.pass();
      expect(waiting(home)).toEqual([REPAIRED.head]);
      carry(home, REPAIRED, NEWER);
      await home.pass();
      expect(waiting(home)).toEqual([REPAIRED.head]);
    },
  );

  // Its batch waits for the newer version by the line not holding this one (`fixLeft`).
  it("takes a declared fix out of the line", async () => {
    const home = await heldBatch();
    expect(await home.batches.declareFix(REPO, FIX.taskId, FIX.head)).toBeUndefined();
    const record = { ...home.record(), line: [FIX, LATER] };
    const newer = (taskId: string) => `${taskId} newer`;
    const unused = () => undefined;
    const read = reconcileCurrentApprovals(
      {
        ...{ now: () => 0, taskNote: unused, settle: unused, addressMoved: unused },
        approved: (taskId, head) => home.approvals.get(taskId) === head || head === newer(taskId),
        repairedTo: newer,
      },
      home.repos.get(REPO) as RepoView,
      record,
    );
    expect(read.line).toEqual([LATER]);
  });
});
