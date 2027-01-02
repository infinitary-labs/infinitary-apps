import type { ReviewFinding } from "@shared/rigor";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewTimersEachTest,
  reportTurn,
  reviewTurn,
  tick,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { declareFirstmateSteps } from "../../../tests/helpers/firstmateStepStory";
import { ASK, commit, F1, reviewedBuilder } from "../../../tests/helpers/reviewedBuilder";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import type { CrewmateSpec } from "./crewSession";
import { Reviews } from "./reviews";
import { innerFactsOf } from "./wakes";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// GTN-87, in another project: the full test suite, a check that project
// requires before a push, failed at the reviewed version in a test another
// open task owned and was fixing. The builder could not fix it there, the
// same auto-fix was refused as already sent, so the reviewer's one way on
// was a question for the captain that no answer could clear, and while it
// stood the builder's next result returned to no reviewer. A finding that
// waits on that task holds the change on it instead.
describe("a finding whose cause another open task owns", () => {
  it("holds the change on that task, asks nobody, and returns the builder's next results", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      const landed = seedTask(tasks, {
        id: "landed",
        title: "An earlier repair",
        status: "running",
      });
      tasks.close(landed.id, { status: "done", reason: "merged", actor: "host" });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      expect(env.rereads()).toHaveLength(1);

      // A question, a closed task and the change itself carry no wait, and record nothing.
      const verdicts = () => tasks.get(taskId)?.delivery?.liveValidation?.reviews.length;
      const before = verdicts();
      const wrong: [ReviewFinding, string][] = [
        [{ ...ASK, waitsOn: owner.key }, "only an auto-fix finding at error or warning"],
        [{ ...F1, waitsOn: landed.key }, "so nothing waits on it any more"],
        [{ ...F1, waitsOn: tasks.get(taskId)?.key }, "the change you read or this review"],
      ];
      for (const [finding, refusal] of wrong)
        await expect(env.recordReview([finding])).rejects.toThrow(refusal);
      expect(verdicts()).toBe(before);
      expect(tasks.graph.waitingOn(taskId)).toEqual([]);

      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      expect(verdicts()).toBe((before ?? 0) + 1);
      expect(tasks.get(taskId)?.delivery?.reviewVerdict).toBe("findings");
      expect(tasks.graph.waitingOn(taskId).map((task) => task.id)).toEqual([owner.id]);
      expect(env.fixes()).toHaveLength(1);
      expect(env.asks()).toEqual([]);

      // A new result at the same version, then a revised version, each go back to review.
      await env.builderReports("call", "The suite passed at this version once the repair landed.");
      expect(env.rereads()).toHaveLength(2);
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      await commit(env, "Bring the branch up to date with the repair");
      await env.builderReports("call", "The suite passed at the updated version.");
      expect(env.rereads()).toHaveLength(3);
      expect(env.rereads().at(-1)).toContain("The suite passed at the updated version.");
      expect(env.asks()).toEqual([]);
    } finally {
      env.repo.dispose();
    }
  });

  // A refused report leaves nothing of its review behind: no record, no
  // wait and no verdict for the turn's end to settle.
  it("writes nothing of a review whose report is refused", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId, reviewId, specs, ops } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      const verdicts = () => tasks.get(taskId)?.delivery?.liveValidation?.reviews.length;
      const before = verdicts();
      await expect(
        (specs[1] as CrewmateSpec).onReport?.("The answer leaves a finding.", undefined, {
          validation: typedReview(tasks, reviewId, {
            code: "findings",
            findings: [{ ...F1, waitsOn: owner.key }],
          }),
          waitsOn: ["no-such-task"],
        }),
      ).rejects.toThrow();
      expect(verdicts()).toBe(before);
      expect(tasks.graph.waitingOn(taskId)).toEqual([]);
      expect(tasks.graph.waitingOn(reviewId)).toEqual([]);
      const wakes = ops.length;
      await reportTurn(env.reviewer, reviewId, "The answer leaves a finding.");
      await tick();
      expect(verdicts()).toBe(before);
      expect(tasks.graph.waitingOn(taskId)).toEqual([]);
      expect(ops.slice(wakes).join("\n")).toContain("so no verdict was recorded");
    } finally {
      env.repo.dispose();
    }
  });

  // The owner's work landing resumes the builder as any closed wait does;
  // the change stays held until the review reads the passing result at the
  // revised version.
  it("keeps the change held after the owner lands until the review clears the revised version", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId, reviewId, specs, supervisor, builder, reviewer } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      expect(tasks.get(taskId)?.delivery?.reviewVerdict).toBe("findings");
      // The builder hears what F1 waits on and says it waits too; the review keeps the wait.
      await env.builderReports("call", "F1 waits on the other repair; nothing to commit yet.");
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);

      const turns = builder.promptCalls.length;
      tasks.close(owner.id, { status: "done", reason: "merged", actor: "captain" });
      await supervisor.watch.sweepGates(Date.now());
      await tick();
      expect(builder.promptCalls).toHaveLength(turns + 1);
      expect(builder.promptCalls.at(-1)).toBe(
        `${owner.key} "Repair the failing speech test", which your task could not merge before, is done. Carry on from where you stopped.`,
      );
      expect(tasks.graph.waitingOn(taskId)).toEqual([]);
      expect(tasks.get(taskId)?.delivery?.reviewVerdict).toBe("findings");

      const revised = await commit(env, "Bring the branch up to date with the repair");
      const passed = "The suite passed at the updated version.";
      await specs[0]?.onReport?.(passed);
      await reportTurn(builder, taskId, passed);
      await tick();
      expect(env.rereads().at(-1)).toContain(passed);
      expect(tasks.get(reviewId)?.delivery?.headSha).toBe(revised);
      expect(tasks.get(taskId)?.delivery?.reviewVerdict).toBe("findings");

      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "verdict: pass\nrisk: low", {
        code: "clear",
        findings: [],
      });
      await tick();
      expect(tasks.get(taskId)?.delivery?.liveValidation?.reviews.at(-1)).toMatchObject({
        head: revised,
        code: "clear",
      });
      expect(tasks.get(taskId)?.delivery?.reviewVerdict).toBe("pass");
      expect(env.asks()).toEqual([]);
    } finally {
      env.repo.dispose();
    }
  });

  it("tells the builder once what each waiting finding waits on", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      expect(env.waits()).toHaveLength(1);
      const word = env.waits()[0];
      expect(word).toContain(`waiting on ${owner.key} "Repair the failing speech test"`);
      expect(word).toContain(`F1 warning ${F1.file}:${F1.line} ${F1.text}`);
      expect(word).toContain("No fix is asked of you for it.");
      expect(word).toContain("run the check the finding names again");
      expect(env.fixes()).toHaveLength(1);

      // Its answer that the cause is its own returns to the review at this version.
      const own =
        "F1's cause is in this change after all: the speech test fails without the other repair's files.";
      await env.builderReports("call", own);
      expect(env.rereads().at(-1)).toContain(own);

      // The same finding on the same task is not told again; a new one is.
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      expect(env.waits()).toHaveLength(1);
      await env.builderReports("call", "Still waiting on the other repair.");
      await env.reverdict([
        { ...F1, waitsOn: owner.key },
        { ...F1, id: "F3", line: 240, waitsOn: owner.key },
      ]);
      expect(env.waits()).toHaveLength(2);
      expect(env.waits()[1]).toContain(`F3 warning ${F1.file}:240`);
      expect(env.asks()).toEqual([]);
    } finally {
      env.repo.dispose();
    }
  });

  // A reviewer that corrects the task it named, drops the wait or clears the
  // review leaves no link of its own behind to refuse the merge card, also
  // once its wait moved on with the work; a link it did not write, or one
  // the builder's report or the first mate named again since, stays, and so
  // does one another wait joined when its work moved on.
  it("ends the waits the review no longer names, moved or not, and keeps the ones others claim", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId, reviewId, specs, reviewer } = env;
      const open = (id: string, title: string) => seedTask(tasks, { id, title, status: "running" });
      const named = open("named", "Repair the failing speech test");
      const alone = open("alone", "Repair the speech test's timing");
      const corrected = open("corrected", "Repair the speech test's fixture");
      const carrier = open("carrier", "Carry on the fixture repair");
      const again = open("again", "Repair the speech settings");
      const before = open("before", "Move the speech settings");
      const mine = open("mine", "Repair the speech recorder");
      const taken = open("taken", "Carry on the recorder repair");
      const shipped = open("shipped", "Ship the recorder's first slice");
      const rest = open("rest", "Finish the recorder's other slices");
      const pair = open("pair", "Repair the speech test's clock");
      const partner = open("partner", "Carry on the clock repair");
      // A wait the change had before any review named it.
      tasks.graph.linkWaits(taskId, [before.id], "firstmate");
      const waits = () =>
        tasks.graph
          .waitingOn(taskId)
          .map((task) => task.id)
          .sort();
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([
        { ...F1, waitsOn: named.key },
        { ...F1, id: "F3", waitsOn: before.key },
        { ...F1, id: "F4", waitsOn: alone.key },
        { ...F1, id: "F7", waitsOn: pair.key },
      ]);
      expect(waits()).toEqual(["alone", "before", "named", "pair"]);

      // The builder's own report says its task waits on the speech test repair too.
      await env.builderReports(
        "call",
        "The speech test fails in the fixture repair's work, and this change waits on the speech test repair.",
        [named.key, mine.key, shipped.key],
      );
      await env.reverdict([
        { ...F1, waitsOn: corrected.key },
        { ...F1, id: "F3", waitsOn: again.key },
        { ...F1, id: "F5", waitsOn: taken.key },
        { ...F1, id: "F6", waitsOn: rest.key },
        { ...F1, id: "F7", waitsOn: pair.key },
        { ...F1, id: "F8", waitsOn: partner.key },
      ]);
      expect(waits()).toEqual([
        "again",
        "before",
        "corrected",
        "mine",
        "named",
        "pair",
        "partner",
        "rest",
        "shipped",
        "taken",
      ]);

      // The fixture repair's work moves on to another task, its wait with it,
      // and the first mate writes the settings wait again as its own. The
      // builder's own waits move on to the tasks the review already waits
      // on: the recorder repair is replaced, and the shipped slice's
      // after-merge step hands its wait to the rest of the work. Of the
      // review's own two clock waits, one moves on to the other.
      tasks.graph.link(corrected.id, carrier.id, "replaced-by", "firstmate");
      tasks.graph.link(again.id, taskId, "blocks", "firstmate");
      tasks.graph.link(mine.id, taken.id, "replaced-by", "firstmate");
      expect(tasks.graph.carryWait(shipped.id, taskId, rest.id, "host", Date.now())).toBe(true);
      tasks.graph.link(pair.id, partner.id, "replaced-by", "firstmate");
      await tick();
      expect(waits()).toEqual(["again", "before", "carrier", "named", "partner", "rest", "taken"]);

      await env.builderReports("call", "The suite passed at this version.");
      await reviewTurn({ tasks, specs }, reviewer, 1, reviewId, "verdict: pass\nrisk: low", {
        code: "clear",
        findings: [],
      });
      await tick();
      expect(tasks.get(taskId)?.delivery?.liveValidation?.reviews.at(-1)?.code).toBe("clear");
      expect(waits()).toEqual(["again", "before", "named", "rest", "taken"]);
    } finally {
      env.repo.dispose();
    }
  });

  // A fix sent before its finding waited on other work goes once more when
  // that wait is over: the owner lands, and the builder's result at the same
  // version still shows the finding, though its answer to the wait already
  // went to the review.
  it("sends a finding again once its wait is over, and only once", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId, specs, supervisor, builder } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      expect(env.fixes()).toHaveLength(1);
      // The builder reads what F1 waits on and answers that it waits too.
      const waiting = "F1 waits on the other repair; nothing to commit yet.";
      await env.builderReports("call", waiting);
      expect(env.rereads().at(-1)).toContain(waiting);
      const rereads = env.rereads().length;
      // The reviewer reads it and records no new verdict.
      await endTurn(env.reviewer, env.reviewId);

      const turns = builder.promptCalls.length;
      tasks.close(owner.id, { status: "done", reason: "merged", actor: "captain" });
      await supervisor.watch.sweepGates(Date.now());
      await tick();
      expect(builder.promptCalls).toHaveLength(turns + 1);
      const still = "The speech test still fails at this version with the repair landed.";
      await specs[0]?.onReport?.(still);
      await reportTurn(builder, taskId, still);
      await tick();
      expect(env.rereads()).toHaveLength(rereads + 1);
      expect(env.rereads().at(-1)).toContain(still);
      // Its next answer at that version before a new verdict is not read again.
      await env.builderReports("call", "Nothing new at this version.");
      expect(env.rereads()).toHaveLength(rereads + 1);

      await env.reverdict([F1]);
      expect(env.fixes()).toHaveLength(2);

      await env.builderReports("call", "F1 is not mine to fix here.");
      await expect(env.recordReview([F1])).rejects.toThrow(
        "Finding F1 already went to the builder as auto-fix at this version",
      );
    } finally {
      env.repo.dispose();
    }
  });

  // A report whose turn ends only after the other work landed answers what
  // its builder knew when it made it: the wait still running, whose answer
  // already went. The result the builder reports once it lands returns, once.
  it("returns the result reported after a wait ended, not a report made before it", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId, specs, supervisor, builder } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      const waiting = "F1 waits on the other repair; nothing to commit yet.";
      await env.builderReports("call", waiting);
      expect(env.rereads().at(-1)).toContain(waiting);
      const rereads = env.rereads().length;
      await endTurn(env.reviewer, env.reviewId);

      const turns = builder.promptCalls.length;
      await supervisor.steer.steerCrewmate(taskId, "Say where F1 stands.");
      await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(turns + 1));
      const before = "Still waiting on the other repair; nothing new to commit.";
      await specs[0]?.onReport?.(before);
      tasks.close(owner.id, { status: "done", reason: "merged", actor: "captain" });
      await supervisor.watch.sweepGates(Date.now());
      await reportTurn(builder, taskId, before);
      await tick();
      expect(env.rereads()).toHaveLength(rereads);

      const still = "The speech test still fails at this version with the repair landed.";
      await env.builderReports("call", still);
      expect(env.rereads()).toHaveLength(rereads + 1);
      expect(env.rereads().at(-1)).toContain(still);
      await env.builderReports("call", "Nothing new at this version.");
      expect(env.rereads()).toHaveLength(rereads + 1);
    } finally {
      env.repo.dispose();
    }
  });

  // A builder busy when the other work lands hears of it only once its turn
  // reads the word of that close: a report it makes before then answers the
  // wait it knew, and its result once it read that word returns, once.
  it("returns the result reported once the builder read its wait ended, not one made before", async () => {
    const env = await reviewedBuilder();
    try {
      const { tasks, taskId, specs, supervisor, builder } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      const waiting = "F1 waits on the other repair; nothing to commit yet.";
      await env.builderReports("call", waiting);
      expect(env.rereads().at(-1)).toContain(waiting);
      const rereads = env.rereads().length;
      await endTurn(env.reviewer, env.reviewId);

      const turns = builder.promptCalls.length;
      await supervisor.steer.steerCrewmate(taskId, "Say where F1 stands.");
      await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(turns + 1));
      tasks.close(owner.id, { status: "done", reason: "merged", actor: "captain" });
      await supervisor.watch.sweepGates(Date.now());
      await tick();
      // The word of that close is steered into the turn, which has not read it yet.
      const told = () =>
        vi
          .mocked(builder.steer)
          .mock.calls.filter(([text]) => String(text).includes(`${owner.key} "${owner.title}"`));
      expect(told()).toHaveLength(1);
      expect(
        supervisor.facts.unheardRows(taskId).map(({ facts }) => innerFactsOf(facts)?.kind),
      ).toContain("dependency-closed");
      const stale = "Still waiting on the other repair; nothing new to commit.";
      await specs[0]?.onReport?.(stale);
      await reportTurn(builder, taskId, stale);
      await tick();
      expect(env.rereads()).toHaveLength(rereads);

      const still = "The speech test still fails at this version with the repair landed.";
      await env.builderReports("call", still);
      expect(env.rereads()).toHaveLength(rereads + 1);
      expect(env.rereads().at(-1)).toContain(still);
      await env.builderReports("call", "Nothing new at this version.");
      expect(env.rereads()).toHaveLength(rereads + 1);
      expect(told()).toHaveLength(1);
    } finally {
      env.repo.dispose();
    }
  });

  // The same when the work it waits on is the part the builder was built on,
  // and that part closes without merging: the word that the part under it
  // closed tells the builder in place of its wait's end, and its result once
  // it read that word returns, once.
  it("returns the result reported once the builder read the part under it closed, not one made before", async () => {
    const env = await reviewedBuilder();
    // What each return of a builder's report decided, in order.
    const returns: Promise<unknown>[] = [];
    const { returnToReview } = Reviews.prototype;
    const spy = vi.spyOn(Reviews.prototype, "returnToReview").mockImplementation(function (
      this: Reviews,
      ...args
    ) {
      const returned = returnToReview.apply(this, args);
      returns.push(returned);
      return returned;
    });
    const decided = async (count: number) => {
      await tick();
      expect(returns).toHaveLength(count);
      return await returns.at(-1);
    };
    try {
      const { tasks, taskId, specs, supervisor, builder, workspace } = env;
      const owner = seedTask(tasks, {
        id: "owner",
        title: "Repair the failing speech test",
        status: "running",
      });
      await env.builderReports(
        "call",
        "F1 fails in the speech test the other repair owns; nothing to commit.",
      );
      await env.reverdict([{ ...F1, waitsOn: owner.key }]);
      const waiting = "F1 waits on the other repair; nothing to commit yet.";
      await env.builderReports("call", waiting);
      expect(env.rereads().at(-1)).toContain(waiting);
      const rereads = env.rereads().length;
      await endTurn(env.reviewer, env.reviewId);

      // The builder started on that part's approved version, which its head still builds on.
      const under = "b".repeat(40);
      seedDelivery(tasks, owner.id, {
        mergeAuthorization: standingApproval({ approvedHead: under }),
      });
      tasks.placement.setBuiltOn(taskId, { task: owner.key, branch: "inf/speech", head: under });
      Object.assign(workspace, { builtOnAt: vi.fn(async () => under) });
      const turns = builder.promptCalls.length;
      await supervisor.steer.steerCrewmate(taskId, "Say where F1 stands.");
      await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(turns + 1));
      const told = () =>
        vi.mocked(builder.steer).mock.calls.filter(([text]) => String(text).includes(owner.key));
      const steered = told().length;
      tasks.close(owner.id, { status: "dropped", reason: "cancelled", actor: "captain" });
      await supervisor.watch.sweepGates(Date.now());
      await tick();
      // Only the word that the part under it closed is steered into the turn, unread yet.
      expect(told()).toHaveLength(steered + 1);
      const unheard = () =>
        supervisor.facts.unheardRows(taskId).map(({ facts }) => innerFactsOf(facts)?.kind);
      expect(unheard()).toContain("base-closed-unmerged");
      expect(unheard()).not.toContain("dependency-closed");
      const asked = returns.length;
      const stale = "Still waiting on the other repair; nothing new to commit.";
      await specs[0]?.onReport?.(stale);
      await reportTurn(builder, taskId, stale);
      expect(await decided(asked + 1)).toBe("spent");

      const still = "The speech test still fails at this version without the other repair.";
      await env.builderReports("call", still);
      expect(await decided(asked + 2)).toBe("returned");
      await vi.waitFor(() => expect(env.rereads()).toHaveLength(rereads + 1));
      expect(env.rereads().at(-1)).toContain(still);
      await env.builderReports("call", "Nothing new at this version.");
      expect(await decided(asked + 3)).toBe("spent");
      expect(env.rereads()).toHaveLength(rereads + 1);
      expect(told()).toHaveLength(steered + 1);
    } finally {
      spy.mockRestore();
      env.repo.dispose();
    }
  });

  // A slice that merges hands the rest of its work, and the change's wait on
  // it, to an after-merge step with no replacement between them: the
  // finding waits on that step from then on, so the slice's merge ends no
  // wait, the reviewer may keep naming the slice, and the step's close
  // returns the builder's result at the same version once. The same holds
  // when the reviewer names a task the slice had replaced before, when a
  // task replaces the slice after its merge, since the wait had left it
  // already, and when both hold: the wait goes from the named task to the
  // slice, and on to the step, not to the slice's replacement.
  it.each([
    ["the slice", false, false],
    ["a task the slice replaced", true, false],
    ["the slice, replaced after its merge", false, true],
    ["a task the slice replaced, with the slice replaced after its merge", true, true],
  ])(
    "keeps a finding waiting on the after-merge step its work moved to, named by %s",
    async (_naming, replacedSlice, sliceReplaced) => {
      const env = await reviewedBuilder();
      try {
        const { tasks, taskId, supervisor, builder, specs } = env;
        const open = (id: string, title: string) =>
          seedTask(tasks, { id, title, status: "running" });
        const slice = open("slice", "Ship the speech test's first slice");
        const rest = open("rest", "Finish the speech test repair");
        let named = slice;
        if (replacedSlice) {
          named = open("dropped", "Repair the speech test");
          tasks.close(named.id, {
            status: "dropped",
            reason: "superseded",
            actor: "firstmate",
          });
          tasks.graph.link(named.id, slice.id, "replaced-by", "firstmate");
        }
        await env.builderReports(
          "call",
          "F1 fails in the speech test the other repair owns; nothing to commit.",
        );
        await env.reverdict([{ ...F1, waitsOn: named.key }]);
        expect(tasks.graph.waitingOn(taskId).map((task) => task.id)).toEqual([slice.id]);
        const waiting = "F1 waits on the other repair; nothing to commit yet.";
        await env.builderReports("call", waiting);
        expect(env.rereads().at(-1)).toContain(waiting);
        await endTurn(env.reviewer, env.reviewId);

        declareFirstmateSteps(tasks, slice.id, [
          { task: rest.key, holds: [tasks.get(taskId)?.key ?? taskId] },
        ]);
        tasks.close(slice.id, { status: "done", reason: "merged", actor: "captain" });
        await supervisor.watch.sweepGates(Date.now());
        await tick();
        expect(tasks.graph.waitingOn(taskId).map((task) => task.id)).toEqual([rest.id]);
        if (sliceReplaced) {
          const later = open("later", "Redo the speech test's later slices");
          tasks.graph.link(slice.id, later.id, "replaced-by", "firstmate");
          expect(tasks.graph.waitingOn(taskId).map((task) => task.id)).toEqual([rest.id]);
        }
        // Its result while the step still runs answers nothing new.
        const rereads = env.rereads().length;
        await env.builderReports("call", "The speech test still fails at this version.");
        expect(env.rereads()).toHaveLength(rereads);

        // The reviewer keeps naming the same task; the builder hears the step it waits on now.
        await env.reverdict([{ ...F1, waitsOn: named.key }]);
        expect(env.waits().at(-1)).toContain(`waiting on ${rest.key} "${rest.title}"`);
        expect(tasks.graph.waitingOn(taskId).map((task) => task.id)).toEqual([rest.id]);
        await env.builderReports("call", waiting);
        expect(env.rereads()).toHaveLength(rereads + 1);
        await endTurn(env.reviewer, env.reviewId);

        const turns = builder.promptCalls.length;
        tasks.close(rest.id, { status: "done", reason: "merged", actor: "captain" });
        await supervisor.watch.sweepGates(Date.now());
        await tick();
        expect(builder.promptCalls).toHaveLength(turns + 1);
        const still = "The speech test still fails at this version with the rest landed.";
        await specs[0]?.onReport?.(still);
        await reportTurn(builder, taskId, still);
        await tick();
        expect(env.rereads()).toHaveLength(rereads + 2);
        expect(env.rereads().at(-1)).toContain(still);
        await env.builderReports("call", "Nothing new at this version.");
        expect(env.rereads()).toHaveLength(rereads + 2);
        expect(env.asks()).toEqual([]);
      } finally {
        env.repo.dispose();
      }
    },
  );
});
