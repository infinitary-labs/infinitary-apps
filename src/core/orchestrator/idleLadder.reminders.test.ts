/**
 * What the first mate is reminded of once an idle crewmate's request or
 * finished report sits unanswered (`IdleLadder`; docs/report-sort.md): the
 * work built on the task, the quiet reminders and the provider's still-down wake.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts) and reads what it answers, the cards and the record.
 */

import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
} from "../../../tests/helpers/crewHarness";
import {
  failTurn,
  idleLadderHarness,
  idleWakes,
  minutes,
  settle,
  wakesThroughInbox,
} from "../../../tests/helpers/idleLadderHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { seedTask } from "../tasks/seedTask";
import { SUPERVISOR_STEER } from "./crewRuntime";
import { JOB_BOUND_MS, STALL_WAKE_MS, STILL_DOWN_MS } from "./idleLadder";
import { IDLE_NUDGE_TEXT } from "./idleWakes";
import { Ticker } from "./ticker";

fakeCrewTimersEachTest();

describe("the idle ladder (idle crew recovery, docs/report-sort.md)", () => {
  const { clock, hostClock, clockedSetup, stopped, sweepWhenDue } = idleLadderHarness();
  const failureWakes = (ops: string[]) =>
    ops.filter((line) => line.includes("failed at the provider"));
  // INF-976: INF-926 had already built INF-797's answer and merged when
  // INF-797 asked again, and the reminders said only that nothing was
  // started since, so the same build was filed again as INF-971.
  describe("a request the first mate is reminded of reads the work built on its task (INF-976)", () => {
    const ASK = "Build the plan the captain approved.";
    const askedWakes = (ops: string[]) => ops.filter((line) => line.includes("ago to act:"));

    async function asks(harness: Awaited<ReturnType<typeof stopped>>) {
      const { supervisor, crewmate, specs, tasks, taskId } = harness;
      await supervisor.steer.steerCrewmate(taskId, "the captain approved it");
      await settle();
      specs.at(-1)?.onReport?.("The captain approved the plan.", undefined, {
        needsFirstmate: ASK,
      });
      await endTurn(crewmate, taskId);
      return tasks.get(taskId)?.idleSince ?? clock.now;
    }

    function mergedBuilder(
      harness: Awaited<ReturnType<typeof stopped>>,
      id: string,
      basis: string,
    ) {
      const { tasks } = harness;
      tasks.create({
        id,
        title: "Build the plan",
        prompt: "p",
        repoId: null,
        shape: { kind: "implement", basis },
      });
      seedDelivery(
        tasks,
        id,
        { prNumber: 364, changeLabel: "#364" },
        { kind: "pr_opened", text: "PR #364" },
      );
      tasks.close(id, { status: "done", reason: "merged", actor: "captain", text: "merged" });
      return tasks.get(id)?.key ?? id;
    }

    it("names merged work built on it in the report and in each reminder, and an older build answers no newer request", async () => {
      const harness = await stopped();
      const { supervisor, ops, tasks, taskId } = harness;
      const key = tasks.get(taskId)?.key ?? taskId;
      const builder = mergedBuilder(harness, "builder", key);
      clock.now += 1000;
      const askedAt = await asks(harness);
      const built = ` Work built on this task, open or closed: ${builder} "Build the plan" (done: merged, #364).`;
      expect(ops.find((line) => line.includes(`It asks the first mate to act: ${ASK}`))).toContain(
        built,
      );

      clock.now = askedAt + minutes(31);
      supervisor.watch.reconcileIdle(clock.now);
      await settle();
      const [reminder] = askedWakes(ops);
      expect(reminder).toContain(`no task built on it or under it was created or started.${built}`);
    });

    it("keeps a build started after the request as the first mate's act once it merged and closed, by id or key", async () => {
      for (const by of ["id", "key"] as const) {
        const harness = await stopped();
        const { supervisor, ops, tasks, taskId } = harness;
        const askedAt = await asks(harness);
        clock.now += 1000;
        mergedBuilder(
          harness,
          `builder-${by}`,
          by === "id" ? taskId : (tasks.get(taskId)?.key ?? ""),
        );
        for (const idle of [31, 62]) {
          clock.now = askedAt + minutes(idle);
          supervisor.watch.reconcileIdle(clock.now);
          await settle();
        }
        expect(askedWakes(ops), by).toEqual([]);
      }
    });
  });

  // INF-8303's finding 2: INF-8104 asked the first mate to start INF-8107,
  // naming it in waits_on, and the first mate started it within a minute;
  // the 30-minute reminder still came, because the start landed on the
  // waited-on task's row, not the asker's.
  describe("a request whose waits_on names a task counts that task's start as the first mate's act", () => {
    const ASK = "Start the builder this plan waits on.";
    const askedWakes = (ops: string[]) => ops.filter((line) => line.includes("ago to act:"));

    async function asksWaitingOnBuilder(harness: Awaited<ReturnType<typeof stopped>>) {
      const { supervisor, crewmate, specs, tasks, taskId } = harness;
      const builder = seedTask(tasks, {
        id: "waited-builder",
        title: "Build the approved plan",
        status: "queued",
        startPolicy: "on-request",
      });
      await supervisor.steer.steerCrewmate(taskId, "the captain approved it");
      await settle();
      specs.at(-1)?.onReport?.("The captain approved the plan.", undefined, {
        needsFirstmate: ASK,
        waitsOn: [builder.key],
      });
      await endTurn(crewmate, taskId);
      return { builder, askedAt: tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? clock.now };
    }

    it("sends no reminder once the waited-on task started after the ask", async () => {
      const harness = await stopped();
      const { supervisor, ops, tasks } = harness;
      const { builder, askedAt } = await asksWaitingOnBuilder(harness);
      clock.now = askedAt + minutes(1);
      expect(tasks.starts.claimForDispatch(builder.id)).toBe(true);
      for (const idle of [31, 62]) {
        clock.now = askedAt + minutes(idle);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
      }
      expect(askedWakes(ops)).toEqual([]);
    });

    it("still reminds while the waited-on task has not started", async () => {
      const harness = await stopped();
      const { supervisor, ops } = harness;
      const { askedAt } = await asksWaitingOnBuilder(harness);
      clock.now = askedAt + minutes(31);
      supervisor.watch.reconcileIdle(clock.now);
      await settle();
      expect(askedWakes(ops)).toHaveLength(1);
      expect(askedWakes(ops)[0]).toContain(ASK);
    });
  });

  // A request used to be dropped by the crewmate's next turn, even one the
  // app itself started, so no reminder ever came and the work was lost.
  describe("a request the first mate has not acted on outlives the crewmate's later turns", () => {
    const ASK = "The review card's answer also asks for an export button. Route it.";
    const NEWER = "The export also needs a date filter. Route that too.";
    const askedWakes = (ops: string[]) => ops.filter((line) => line.includes("ago to act:"));
    const closedWakes = (ops: string[]) =>
      ops.filter((line) => line.includes("was still unanswered:"));

    async function turn(
      harness: Awaited<ReturnType<typeof stopped>>,
      declared: { needsFirstmate?: string } = {},
    ) {
      const { supervisor, crewmate, specs, taskId } = harness;
      // The app's own steer: one from the first mate would be its act.
      await supervisor.steer.steerInternal(
        taskId,
        "The change under review moved.",
        SUPERVISOR_STEER,
      );
      await settle();
      specs.at(-1)?.onReport?.("Read it again.", undefined, declared);
      await endTurn(crewmate, taskId);
    }

    /** Asks, then runs one more turn two minutes on that says nothing of it. */
    async function askedThenMovedOn() {
      const harness = await stopped();
      await turn(harness, { needsFirstmate: ASK });
      const askedAt = harness.tasks.get(harness.taskId)?.delivery?.needsFirstmate?.at ?? clock.now;
      const at = async (min: number) => {
        clock.now = askedAt + minutes(min);
        harness.supervisor.watch.reconcileIdle(clock.now);
        await settle();
      };
      clock.now = askedAt + minutes(2);
      await turn(harness);
      return { ...harness, at };
    }

    it("reminds twice, thirty minutes apart, however many turns run in between", async () => {
      const harness = await askedThenMovedOn();
      const { ops, tasks, taskId, at } = harness;
      await at(29);
      expect(askedWakes(ops)).toHaveLength(0);
      await at(31);
      expect(askedWakes(ops)).toHaveLength(1);
      await turn(harness);
      await at(40);
      expect(askedWakes(ops)).toHaveLength(1);
      await at(62);
      await turn(harness);
      for (const min of [95, 200]) await at(min);
      expect(askedWakes(ops)).toHaveLength(2);
      expect(askedWakes(ops)[1]).toContain(ASK);
      expect(askedWakes(ops)[1]).toContain("This is the last reminder");
      expect(askedWakes(ops)[1]).not.toContain("says it is stalled");
      expect(tasks.get(taskId)?.delivery?.needsFirstmate?.request).toBe(ASK);
    });

    it("counts a reminder sent before the later turn as one of the two", async () => {
      const harness = await stopped();
      const { supervisor, ops, tasks, taskId } = harness;
      await turn(harness, { needsFirstmate: ASK });
      const askedAt = tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? clock.now;
      for (const min of [31, 33, 62, 95]) {
        clock.now = askedAt + minutes(min);
        if (min === 33) await turn(harness);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
      }
      expect(askedWakes(ops)).toHaveLength(2);
    });

    it("keeps its two when a later report says the work is finished", async () => {
      const harness = await askedThenMovedOn();
      const { ops, supervisor, crewmate, specs, taskId, at } = harness;
      await supervisor.steer.steerInternal(taskId, "Anything left?", SUPERVISOR_STEER);
      await settle();
      specs.at(-1)?.onReport?.("Nothing left.", undefined, { finished: true });
      await endTurn(crewmate, taskId);
      for (const min of [33, 66, 99, 132, 200]) await at(min);
      expect(askedWakes(ops)).toHaveLength(2);
    });

    it("still nudges its crewmate as any idle one", async () => {
      const { crewmate, at } = await askedThenMovedOn();
      await at(13);
      expect(crewmate.promptCalls.at(-1)).toContain(IDLE_NUDGE_TEXT);
    });

    it("drops the request at the next turn once the first mate acted on it", async () => {
      const harness = await askedThenMovedOn();
      const { ops, tasks, taskId, at } = harness;
      clock.now += 1000;
      tasks.create({
        id: "export-button",
        title: "Add the export button",
        prompt: "p",
        repoId: null,
        shape: { kind: "implement", basis: taskId },
      });
      await turn(harness);
      for (const min of [31, 62]) await at(min);
      expect(askedWakes(ops)).toEqual([]);
      expect(tasks.get(taskId)?.delivery?.needsFirstmate).toBeUndefined();
    });

    // The captain's choice: an older unanswered request goes out with a newer one.
    it("sends the older request's words along with a newer one", async () => {
      const harness = await askedThenMovedOn();
      const { ops, at } = harness;
      await turn(harness, { needsFirstmate: NEWER });
      for (const min of [33, 64, 95]) await at(min);
      expect(askedWakes(ops)).toHaveLength(2);
      for (const wake of askedWakes(ops)) {
        expect(wake).toContain(NEWER);
        expect(wake).toContain(ASK);
      }
    });

    it("leaves a request the first mate acted on out of a newer one", async () => {
      const harness = await askedThenMovedOn();
      const { tasks, taskId } = harness;
      clock.now += 1000;
      tasks.create({
        id: "export-button",
        title: "Add the export button",
        prompt: "p",
        repoId: null,
        shape: { kind: "implement", basis: taskId },
      });
      await turn(harness, { needsFirstmate: NEWER });
      expect(tasks.get(taskId)?.delivery?.needsFirstmate?.request).toBe(NEWER);
    });

    for (const [second, act] of [
      ["leaves out a relayed request the first mate acted on in the same turn", true],
      ["wakes no second time when a joined request is reported again", false],
    ] as const) {
      it(second, async () => {
        const harness = await askedThenMovedOn();
        const { supervisor, specs, ops, tasks, taskId } = harness;
        await supervisor.steer.steerInternal(taskId, "Look again.", SUPERVISOR_STEER);
        await settle();
        if (!act) {
          specs.at(-1)?.onReport?.("Route this.", undefined, { needsFirstmate: NEWER });
          const wakes = () => ops.filter((line) => line.includes(NEWER)).length;
          const before = wakes();
          // The older of the two, said again, is no news.
          specs.at(-1)?.onReport?.("Route this.", undefined, { needsFirstmate: ASK });
          expect(wakes()).toBe(before);
          return;
        }
        specs.at(-1)?.onReport?.("Route this.", undefined, { needsFirstmate: NEWER });
        clock.now += 1000;
        await supervisor.steer.steerCrewmate(taskId, "On it.");
        await settle();
        clock.now += 1000;
        const third = "The logo is also stale. Route that.";
        specs.at(-1)?.onReport?.("One more.", undefined, { needsFirstmate: third });
        expect(tasks.get(taskId)?.delivery?.needsFirstmate?.request).toBe(third);
      });
    }

    it("names both of two requests one turn reports before either is sent", async () => {
      const harness = await stopped();
      const { supervisor, crewmate, specs, ops, tasks, taskId } = harness;
      tasks.placement.recordShape(taskId, { kind: "review", kind_source: "host:review" }, null);
      await supervisor.steer.steerInternal(taskId, "Look again.", SUPERVISOR_STEER);
      await settle();
      specs.at(-1)?.onReport?.("Two findings.", undefined, { needsFirstmate: ASK });
      specs.at(-1)?.onReport?.("One more.", undefined, { needsFirstmate: NEWER });
      await endTurn(crewmate, taskId);
      const askedAt = tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? clock.now;
      clock.now = askedAt + minutes(31);
      supervisor.watch.reconcileIdle(clock.now);
      await settle();
      expect(askedWakes(ops)[0]).toContain(ASK);
      expect(askedWakes(ops)[0]).toContain(NEWER);
    });

    it("tells the first mate once when the task closes with it unanswered", async () => {
      const { supervisor, ops, tasks, taskId } = await askedThenMovedOn();
      await supervisor.settling.closing.closeTask(taskId, {
        status: "done",
        reason: "merged",
        actor: "captain",
      });
      await settle();
      const key = tasks.get(taskId)?.key ?? taskId;
      expect(closedWakes(ops)).toHaveLength(1);
      expect(closedWakes(ops)[0]).toContain(`task ${key} "Job" is closed`);
      expect(closedWakes(ops)[0]).toContain(ASK);
    });

    it("says nothing when the first mate closes the task itself", async () => {
      const { supervisor, ops, taskId } = await askedThenMovedOn();
      clock.now += 1000;
      await supervisor.settling.closing.closeTask(taskId, {
        status: "done",
        reason: "finished",
        actor: "firstmate",
      });
      await settle();
      expect(closedWakes(ops)).toEqual([]);
    });

    // A reviewer's request was the one lost: it reviews the builder's task,
    // and a review never climbs the ladder.
    it("reminds twice of a reviewer's request and tells of it at the review's close", async () => {
      const { supervisor, ops, tasks, taskId } = await stopped();
      const review = "review-of-export";
      seedTask(tasks, {
        id: review,
        parentId: taskId,
        title: "Review: export",
        status: "idle",
        shape: { kind: "review", kind_source: "host:review" },
      });
      tasks.turns.recordReport(review, {
        text: "Findings.",
        declared: { needsFirstmate: ASK },
      });
      const askedAt = tasks.get(review)?.delivery?.needsFirstmate?.at ?? clock.now;
      for (const min of [29, 31, 62, 95]) {
        clock.now = askedAt + minutes(min);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
        if (min === 29) expect(askedWakes(ops)).toEqual([]);
      }
      expect(askedWakes(ops)).toHaveLength(2);
      expect(askedWakes(ops)[1]).toContain(ASK);
      expect(askedWakes(ops)[1]).not.toContain("says it is stalled");
      await supervisor.settling.closing.closeTask(review, {
        status: "done",
        reason: "finished",
        actor: "captain",
      });
      await settle();
      expect(closedWakes(ops)).toHaveLength(1);
      expect(closedWakes(ops)[0]).toContain(ASK);
    });

    for (const [ending, end] of [
      [
        "a later report that says nothing of it",
        async (harness: Awaited<ReturnType<typeof stopped>>) => {
          harness.specs.at(-1)?.onReport?.("Read it again.");
          await endTurn(harness.crewmate, harness.taskId);
        },
      ],
      [
        "a failure at the provider",
        async (harness: Awaited<ReturnType<typeof stopped>>) => {
          await failTurn(harness.crewmate, harness.taskId);
        },
      ],
    ] as const) {
      it(`keeps a relayed request through ${ending} in the same turn`, async () => {
        const harness = await stopped();
        const { supervisor, specs, ops, tasks, taskId } = harness;
        await supervisor.steer.steerInternal(taskId, "Look again.", SUPERVISOR_STEER);
        await settle();
        specs.at(-1)?.onReport?.("Route this.", undefined, { needsFirstmate: ASK });
        const askedAt = clock.now;
        await end(harness);
        expect(tasks.get(taskId)?.delivery?.needsFirstmate?.request).toBe(ASK);
        clock.now = askedAt + minutes(31);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
        expect(askedWakes(ops)).toHaveLength(1);
      });
    }

    it("counts a reminder sent while the relaying turn still ran", async () => {
      const { supervisor, crewmate, specs, ops, tasks, taskId } = await stopped();
      await supervisor.steer.steerInternal(taskId, "Look again.", SUPERVISOR_STEER);
      await settle();
      specs.at(-1)?.onReport?.("Route this.", undefined, { needsFirstmate: ASK });
      const askedAt = tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? clock.now;
      for (const min of [31, 62, 95, 130]) {
        clock.now = askedAt + minutes(min);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
        if (min === 31) await endTurn(crewmate, taskId);
      }
      expect(askedWakes(ops)).toHaveLength(2);
      expect(crewmate.promptCalls.join("\n")).not.toContain(IDLE_NUDGE_TEXT);
    });

    it("nudges nobody when the relay's wake waited on a busy first mate", async () => {
      const harness = await stopped();
      const { supervisor, crewmate, specs, tasks, taskId } = harness;
      wakesThroughInbox(harness, "paused");
      await supervisor.steer.steerInternal(taskId, "Look again.", SUPERVISOR_STEER);
      await settle();
      specs.at(-1)?.onReport?.("Route this.", undefined, { needsFirstmate: ASK });
      const askedAt = tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? clock.now;
      const at = async (min: number) => {
        clock.now = askedAt + minutes(min);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
      };
      await at(1);
      await endTurn(crewmate, taskId);
      for (const min of [2, 13, 25]) await at(min);
      expect(crewmate.promptCalls.join("\n")).not.toContain(IDLE_NUDGE_TEXT);
    });

    // A review's report is never relayed: it is sent when its turn ends.
    for (const [ending, end] of [
      [
        "a second report that says nothing of it",
        async (harness: Awaited<ReturnType<typeof stopped>>) => {
          harness.specs.at(-1)?.onReport?.("Read it again.");
          await endTurn(harness.crewmate, harness.taskId);
        },
      ],
      [
        "a failure at the provider",
        async (harness: Awaited<ReturnType<typeof stopped>>) => {
          await failTurn(harness.crewmate, harness.taskId);
        },
      ],
    ] as const) {
      it(`keeps a reviewer's request through ${ending} in the same turn`, async () => {
        const harness = await stopped();
        const { supervisor, specs, ops, tasks, taskId } = harness;
        tasks.placement.recordShape(taskId, { kind: "review", kind_source: "host:review" }, null);
        await supervisor.steer.steerInternal(taskId, "Look again.", SUPERVISOR_STEER);
        await settle();
        specs.at(-1)?.onReport?.("Two findings.", undefined, { needsFirstmate: ASK });
        await end(harness);
        const askedAt = tasks.get(taskId)?.delivery?.needsFirstmate?.at ?? clock.now;
        expect(tasks.get(taskId)?.delivery?.needsFirstmate?.request).toBe(ASK);
        clock.now = askedAt + minutes(31);
        supervisor.watch.reconcileIdle(clock.now);
        await settle();
        expect(askedWakes(ops)).toHaveLength(1);
      });
    }
  });

  // INF-1428, built as INF-1670's piece 2: work declared finished with no
  // card of its own up leaves its crewmate nothing to do, so the ladder
  // never nudges it; the first mate's close is raised as its request.
  it("never nudges a crewmate that reported finished with no card up, and reminds the first mate to close it (INF-1428)", async () => {
    const harness = await stopped();
    const { supervisor, crewmate, specs, ops, sorts, ledgerFacts, tasks, taskId } = harness;
    await supervisor.steer.steerCrewmate(taskId, "the captain closed your card");
    await settle();
    expect(
      specs.at(-1)?.onReport?.("PR #612 merged and the captain closed the card.", undefined, {
        finished: true,
      }),
    ).toContain("The first mate hears it when this turn ends and closes your task.");
    await endTurn(crewmate, taskId);
    expect(sorts.at(-1)).toEqual({ taskId, verdict: "captain", rule: "finished" });
    const finishedAt = tasks.get(taskId)?.delivery?.finishedAt ?? clock.now;
    const promptsBefore = crewmate.promptCalls.length;
    const reminders = () => ops.filter((line) => line.includes("ago with no card of its own up"));

    for (const idle of [10, 20, 29]) {
      clock.now = finishedAt + minutes(idle);
      supervisor.watch.reconcileIdle(clock.now);
      await settle();
    }
    expect(crewmate.promptCalls).toHaveLength(promptsBefore);
    expect(reminders()).toEqual([]);

    clock.now = finishedAt + minutes(30);
    supervisor.watch.reconcileIdle(clock.now);
    await settle();
    expect(crewmate.promptCalls).toHaveLength(promptsBefore);
    expect(ledgerFacts.at(-1)).toMatchObject({ kind: "idle-asked", finished: true, wakes: 2 });
    expect(reminders()).toEqual([
      expect.stringContaining(
        `on task ${taskId} "Job" declared its work finished 30m ago with no card of its own up, so nothing is left for it and it is not nudged.`,
      ),
    ]);

    // The first mate acts without closing it: the reminders end, and the
    // crewmate is never nudged.
    const next = seedTask(tasks, {
      id: "next",
      title: "Next",
      status: "queued",
      startPolicy: "on-request",
    });
    supervisor.intake.linkTasks(next.id, taskId, "related");
    const stillOpen = () => ops.filter((line) => line.includes("is still open, with nothing up"));
    clock.now = finishedAt + minutes(59);
    supervisor.watch.reconcileIdle(clock.now);
    await settle();
    expect(stillOpen()).toEqual([]);
    // INF-4072, finding 4 (the captain started "one wake for a task that
    // reported finished and is still open an hour later"): an hour after
    // the finish, the first mate hears once that the task is still open.
    for (const idle of [61, 120, 240]) {
      clock.now = finishedAt + minutes(idle);
      supervisor.watch.reconcileIdle(clock.now);
      await settle();
    }
    expect(stillOpen()).toEqual([
      expect.stringContaining(
        `task ${tasks.get(taskId)?.key || taskId} "Job" declared its work finished 1h 1m ago and is still open`,
      ),
    ]);
    expect(crewmate.promptCalls).toHaveLength(promptsBefore);
    expect(reminders()).toHaveLength(1);
    expect(supervisor.cards.snapshot().filter((card) => card.id.startsWith("card-stall-"))).toEqual(
      [],
    );
  });

  it("the FI3-83 strand: a provider outage keeps the captain's reply and delivers it on recovery", async () => {
    const harness = await stopped();
    const { supervisor, crewmate, specs, taskId, inbox, ops, cards } = harness;
    specs[0]?.onCard?.({
      title: "Pick a course",
      body: "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>",
      actions: [
        { id: "hold", label: "Hold course" },
        { id: "change", label: "Plot new course", default: true },
      ],
    });
    await settle();
    const card = cards().find((entry) => entry.title === "Pick a course") as Card;
    supervisor.cardActions.replyToCard(card.id, "take the northern route");
    await settle();
    const reply = crewmate.promptCalls.at(-1) ?? "";
    expect(reply).toContain("take the northern route");

    // The provider fails the reply's turn nine times, far past the three
    // attempts that used to set it aside for good.
    const start = clock.now;
    await failTurn(crewmate, taskId);
    for (let failure = 2; failure <= 9; failure += 1) {
      await sweepWhenDue(harness, taskId);
      expect(crewmate.promptCalls.at(-1)).toBe(reply);
      await failTurn(crewmate, taskId);
    }
    const [row] = inbox.allFor(taskId);
    expect(row).toMatchObject({ escalatedAt: null, attempts: 0, failures: 9 });
    expect(ops.some((line) => line.includes("could not be delivered"))).toBe(false);
    expect(failureWakes(ops)).toHaveLength(1);
    const stillDown = ops.filter((line) => line.includes("is still failing at the provider"));
    expect(stillDown).toHaveLength(1);
    expect(clock.now - start).toBeGreaterThan(STILL_DOWN_MS);
    // Meanwhile the reply is deliverable, so nothing climbs the ladder.
    expect(idleWakes(ops)).toEqual([]);

    await sweepWhenDue(harness, taskId);
    expect(crewmate.promptCalls.at(-1)).toBe(reply);
    await endTurn(crewmate, taskId);
    expect(inbox.allFor(taskId)).toEqual([]);
    expect(ops.at(-1)).toContain("is answering again after 9 failed tries");
  });

  // Outside issue #2037: while a plan's usage limit kept a crewmate's turns
  // failing, the fifteen-minute still-down wake woke the first mate though
  // nothing about the limit had changed since its first wake named it.
  it("tells a spent allowance once: its first wake says so, and no still-down wake follows", async () => {
    const harness = await stopped();
    const { supervisor, crewmate, taskId, inbox, ops } = harness;
    await supervisor.steer.steerCrewmate(taskId, "use the other library");
    await settle();
    const steer = crewmate.promptCalls.at(-1);
    // Pi's words for a ChatGPT sign-in's spent usage limit (its Codex
    // provider's `parseErrorResponse`).
    const spent = "You have hit your ChatGPT usage limit (plus plan). Try again in ~212 min.";
    const start = clock.now;
    await failTurn(crewmate, taskId, spent);
    for (let failure = 2; failure <= 7; failure += 1) {
      await sweepWhenDue(harness, taskId);
      expect(crewmate.promptCalls.at(-1)).toBe(steer);
      await failTurn(crewmate, taskId, spent);
    }
    expect(clock.now - start).toBeGreaterThan(STILL_DOWN_MS);
    supervisor.watch.reconcileIdle(clock.now);
    await settle();
    expect(inbox.outage(taskId).failures).toBe(7);
    expect(failureWakes(ops)).toHaveLength(1);
    expect(failureWakes(ops)[0]).toContain(spent);
    expect(failureWakes(ops)[0]).toContain(
      "you will hear when it answers again, not while it waits",
    );
    expect(ops.filter((line) => line.includes("is still failing at the provider"))).toEqual([]);
    expect(idleWakes(ops)).toEqual([]);
  });

  it("a brief the provider keeps failing is never set aside, and the outage is watched", async () => {
    const crewmate = fakeCrewmate();
    const harness = wakesThroughInbox(clockedSetup(crewmate));
    const { supervisor, ops, inbox, tasks } = harness;
    const { taskId } = await supervisor.intake.commission({
      title: "Job",
      intent: intentOf("Start"),
    });
    await settle();
    const brief = crewmate.promptCalls[0];
    await failTurn(crewmate, taskId);
    for (let failure = 2; failure <= 6; failure += 1) {
      await sweepWhenDue(harness, taskId);
      await failTurn(crewmate, taskId);
    }
    expect(crewmate.promptCalls).toEqual(Array.from({ length: 6 }, () => brief));
    expect(inbox.allFor(taskId)).toMatchObject([{ escalatedAt: null, failures: 6 }]);
    expect(tasks.get(taskId)?.outcome).toBeNull();
    expect(failureWakes(ops)).toHaveLength(1);
    expect(ops.filter((line) => line.includes("is still failing at the provider"))).toHaveLength(1);
  });

  // INF-5142: a lane waiting for its computer's update waits for that, not
  // for its provider, so the first mate is not told the provider is still
  // down; the outage stays on the lane for when it goes on. The hold is
  // stood in here: its computer side is placedReach.test.ts's.
  it("tells nothing of a provider outage while its lane waits for its computer's update, and keeps the outage", async () => {
    const harness = await stopped();
    const { supervisor, crewmate, taskId, inbox, ops } = harness;
    const stillDown = () => ops.filter((line) => line.includes("is still failing at the provider"));
    await supervisor.steer.steerCrewmate(taskId, "use the other library");
    await settle();
    await failTurn(crewmate, taskId);
    const waiting = vi
      .spyOn(supervisor.updates, "waitsForUpdateThere")
      .mockImplementation((id) => id === taskId);
    clock.now += STILL_DOWN_MS + minutes(1);
    supervisor.watch.reconcileIdle(clock.now);
    await settle();
    expect(stillDown()).toEqual([]);
    expect(inbox.outage(taskId).failures).toBe(1);

    waiting.mockRestore();
    supervisor.watch.reconcileIdle(clock.now);
    await settle();
    expect(stillDown()).toHaveLength(1);
  });

  it("the Claude crewmate's failed turns take the same honest retry", async () => {
    const claude: FakeCrewmate = {
      ...fakeCrewmate(),
      controlProfile: { ...PI_CONTROL_PROFILE, backgroundWork: "client" },
    };
    const harness = await stopped({}, claude);
    const { supervisor, taskId, inbox } = harness;
    await supervisor.steer.steerCrewmate(taskId, "use the other library");
    await settle();
    for (let failure = 1; failure <= 4; failure += 1) {
      await failTurn(claude, taskId, "API Error: 529 Overloaded");
      await sweepWhenDue(harness, taskId);
    }
    expect(inbox.allFor(taskId)).toEqual([]);
    expect(claude.promptCalls.at(-1)).toBe("use the other library");
    await endTurn(claude, taskId);
    expect(inbox.allFor(taskId)).toEqual([]);
  });

  it("a turn the provider failed is still watched, skipping the nudge", async () => {
    const { crewmate, ops, sorts, at, cards } = await stopped();
    // A turn the client began by itself, and failed: its carry-on row takes
    // the retry (crewTurns.ownTurnRetry.test.ts), which this ladder's clock
    // is read without, since no sweep runs here.
    crewmate.emit({ type: "continuation_started" });
    crewmate.emit({ type: "continuation_ended", error: "upstream 500" });
    await settle();
    expect(failureWakes(ops)).toHaveLength(1);
    // That turn started a fresh clock, one that opens past the nudge.
    const prompts = crewmate.promptCalls.length;
    await at(minutes(11));
    expect(crewmate.promptCalls).toHaveLength(prompts);
    await at(minutes(21));
    expect(idleWakes(ops)).toHaveLength(1);
    expect(idleWakes(ops)[0]).not.toContain("nudge");
    expect(idleWakes(ops)[0]).toContain("Its last turn hit a problem: upstream 500");
    expect(sorts.at(-1)?.rule).toBe("idle-wake");
    await at(minutes(51));
    expect(idleWakes(ops)[1]).not.toContain("nudge");
    await at(minutes(81));
    const card = cards().find((entry) => entry.id.startsWith("card-stall-"));
    expect(card?.body).toContain("Your first mate was told twice");
    expect(card?.body).not.toContain("nudged");
  });

  it("a job past its bound earns one wake naming it, and stops counting as moving", async () => {
    let started = clock.now;
    const { crewmate, ops, sorts, taskId, at, idleSince } = await stopped({
      hasRunningJobs: () => true,
      oldestRunningJob: () => ({ jobId: "poll-1", command: "gh run watch", startedAt: started }),
    });
    started = idleSince;
    await at(JOB_BOUND_MS - 1);
    expect(ops.filter((line) => line.includes("background job running"))).toHaveLength(0);
    await at(JOB_BOUND_MS);
    const bound = ops.filter((line) => line.includes("background job running"));
    expect(bound).toHaveLength(1);
    expect(bound[0]).toContain('"gh run watch"');
    expect(sorts.slice(-2)).toEqual([
      { taskId, verdict: "captain", rule: "job-bound" },
      { taskId, verdict: "routine", rule: "idle-nudge" },
    ]);
    expect(crewmate.promptCalls.at(-1)).toBe(IDLE_NUDGE_TEXT);
    await endTurn(crewmate, taskId);
    await at(JOB_BOUND_MS + minutes(5));
    expect(ops.filter((line) => line.includes("background job running"))).toHaveLength(1);
    await at(JOB_BOUND_MS + minutes(10));
    expect(idleWakes(ops)).toHaveLength(1);
  });

  it("a Claude background command the client reports holds the nudge for the job bound, then stops counting", async () => {
    const crewmate = fakeCrewmate();
    const { crewmate: client, ops, sorts, at, idleSince } = await stopped({}, crewmate);
    clock.now = idleSince;
    client.emit({ type: "background_work_changed", count: 1 });
    await at(STALL_WAKE_MS + minutes(5));
    expect(client.promptCalls).not.toContain(IDLE_NUDGE_TEXT);
    expect(sorts.filter((sort) => sort.rule.startsWith("idle"))).toEqual([]);
    await at(JOB_BOUND_MS);
    const bound = ops.filter((line) => line.includes("background job running"));
    expect(bound).toHaveLength(1);
    expect(client.promptCalls.at(-1)).toBe(IDLE_NUDGE_TEXT);
  });

  it("a Claude background command that ended leaves the idle clock to nudge at ten minutes", async () => {
    const crewmate = fakeCrewmate();
    const { crewmate: client, at } = await stopped({}, crewmate);
    client.emit({ type: "background_work_changed", count: 1 });
    client.emit({ type: "background_work_changed", count: 0 });
    await at(STALL_WAKE_MS);
    expect(client.promptCalls.at(-1)).toBe(IDLE_NUDGE_TEXT);
  });

  it("climbs on the host's one ticker: the ladder's reconcile, then the sweeps, each tick, until disposed", async () => {
    const harness = await stopped();
    const { supervisor, crewmate, idleSince } = harness;
    const ticker = new Ticker({ now: hostClock, timers: { repeat: () => 0, cancel: () => {} } });
    const reconcile = vi.spyOn(supervisor.watch, "reconcileIdle");
    const gates = vi.spyOn(supervisor.watch, "sweepGates");
    const lanes = vi.spyOn(supervisor.watch, "sweepInbox");
    const riders: number[] = [];
    supervisor.setFirstmateHooks({
      notifyOp: () => {},
      retryConverse: vi.fn(),
      checkQuiet: (now) => riders.push(now),
    });
    supervisor.watch.startWatchdog(ticker);
    supervisor.watch.startWatchdog(ticker);

    clock.now = idleSince + minutes(10);
    ticker.tick();
    await settle();
    expect(crewmate.promptCalls.at(-1)).toBe(IDLE_NUDGE_TEXT);
    // One reading of the clock, and the order phase 1 relies on: the
    // reconcile runs before the gate sweep, which runs before the lanes.
    expect(reconcile.mock.calls).toEqual([[clock.now]]);
    expect(gates.mock.calls).toEqual([[clock.now]]);
    expect(lanes.mock.calls).toEqual([[clock.now]]);
    expect(riders).toEqual([clock.now]);
    const [reconciled] = reconcile.mock.invocationCallOrder;
    const [swept] = gates.mock.invocationCallOrder;
    const [drained] = lanes.mock.invocationCallOrder;
    expect(reconciled).toBeLessThan(swept ?? 0);
    expect(swept).toBeLessThan(drained ?? 0);

    supervisor.disposeAll();
    ticker.tick();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("a closed task is never read", async () => {
    const closed = await stopped();
    await closed.supervisor.settling.settle.settleTask(closed.taskId, "discard", true);
    await closed.at(minutes(200));
    expect(idleWakes(closed.ops)).toEqual([]);
    expect(closed.sorts.filter((sort) => sort.rule.startsWith("idle"))).toEqual([]);
  });

  it("after a restart it reads an idle record that never reported, and nudges it on its saved clock", async () => {
    const crewmate = fakeCrewmate();
    const { supervisor, tasks, ops, sorts } = clockedSetup(crewmate);
    const quiet = seedTask(tasks, {
      id: "never-reported",
      title: "Never reported",
      status: "completed",
      sessionFile: "/tmp/never.jsonl",
    });
    const reported = seedTask(tasks, {
      id: "reported",
      title: "Reported",
      status: "completed",
      sessionFile: "/tmp/reported.jsonl",
      outcome: "Waiting for the deploy to finish.",
    });
    expect(quiet.outcome).toBeNull();
    const boot = clock.now;
    supervisor.watch.reconcileIdle(boot);
    expect(tasks.get(quiet.id)?.idleSince).toBe(boot);
    clock.now = boot + STALL_WAKE_MS;
    supervisor.watch.reconcileIdle(clock.now);
    // Two conversations open again at once, each on turns of its own (`onConversationTurn`).
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2));
    await settle();
    expect(crewmate.promptCalls).toEqual([IDLE_NUDGE_TEXT, IDLE_NUDGE_TEXT]);
    expect(sorts.map((sort) => [sort.taskId, sort.rule])).toEqual([
      [quiet.id, "idle-nudge"],
      [reported.id, "idle-nudge"],
    ]);
    expect(ops).toEqual([]);
  });
});
