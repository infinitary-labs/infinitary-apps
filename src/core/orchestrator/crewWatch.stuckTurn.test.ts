/**
 * The busy-turn ladder: a running turn with no events gets
 * the first mate's wake at 20 minutes, a repeat at 50 when nothing the first
 * mate did followed, and the host's stall card at 80; a hold on the running
 * turn pauses the repeat and the card until its time. Each case drives a real
 * CrewSupervisor through the crew harness with a scripted clock; the idle
 * ladder's own rungs stay in `idleLadder*.test.ts`.
 */

import type { TaskWork } from "@shared/resources";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { stallCardId } from "./idleStallCardNames";

fakeCrewTimersEachTest();

const MIN = 60_000;

async function quietTurn(options: Parameters<typeof setup>[1] = {}) {
  const crewmate = fakeCrewmate();
  const made = setup(crewmate, options);
  const { taskId } = await made.supervisor.intake.commission({
    title: "Run the bench",
    intent: intentOf("run the bench"),
  });
  await tick();
  const start = Date.now();
  crewmate.emit({ type: "tool_start", taskId, callId: "call-1", toolName: "Bash" });
  const at = async (minutes: number) => {
    vi.setSystemTime(start + minutes * MIN);
    made.supervisor.watch.checkQuietTasks(start + minutes * MIN);
    await tick();
  };
  const wakes = () => made.ops.filter((line) => line.includes("may be stuck"));
  return { ...made, crewmate, taskId, start, at, wakes };
}

describe("the busy-turn ladder", () => {
  it("wakes at 20 minutes, repeats at 50 and raises the stall card at 80", async () => {
    const { at, wakes, cards, taskId } = await quietTurn();

    await at(19);
    expect(wakes()).toHaveLength(0);
    await at(21);
    expect(wakes()).toHaveLength(1);
    await at(49);
    expect(wakes()).toHaveLength(1);

    await at(51);
    expect(wakes()).toHaveLength(2);
    expect(wakes()[1]).toContain("repeats the wake sent thirty minutes ago");
    expect(cards()).toEqual([]);
    await at(79);
    expect(cards()).toEqual([]);

    await at(81);
    const [card] = cards();
    expect(card?.id).toBe(stallCardId(taskId));
    expect(card?.author).toBe("host");
    expect(card?.actions?.map((action) => action.label)).toEqual([
      "Interrupt and nudge",
      "Back to backlog",
      "Discard",
    ]);
    expect(card?.actions?.find((action) => action.default)?.id).toBe("interrupt-nudge");
    // Raised once; later passes add neither a wake nor a second card.
    await at(82);
    await at(140);
    expect(wakes()).toHaveLength(2);
    expect(cards()).toHaveLength(1);
  });

  it("sends no repeat when the first mate steered the turn after the first wake, and the card still comes", async () => {
    const { at, wakes, cards, supervisor, taskId } = await quietTurn();
    await at(21);
    await at(25);
    await supervisor.steer.steerCrewmate(taskId, "Look at what the call waits on.");
    await at(51);
    expect(wakes()).toHaveLength(1);
    expect(cards()).toEqual([]);
    // The steer counts as the first mate's attention: the card waits thirty minutes after it.
    await at(81);
    expect(cards()).toHaveLength(1);
  });

  it("starts over when the turn produces an event, and takes the card down", async () => {
    const { at, wakes, cards, crewmate, taskId, start } = await quietTurn();
    await at(21);
    await at(51);
    await at(81);
    expect(cards()).toHaveLength(1);

    vi.setSystemTime(start + 82 * MIN);
    crewmate.emit({ type: "assistant_delta", taskId, text: "back" });
    await tick();
    expect(cards()).toEqual([]);
    await at(82 + 21);
    expect(wakes()).toHaveLength(3);
  });

  it("interrupts and nudges from the card's first action, and parks from its second", async () => {
    const { at, cards, supervisor, taskId, tasks } = await quietTurn();
    await at(21);
    await at(51);
    await at(81);
    const actions = cards()[0]?.actions ?? [];
    const interrupt = actions.find((action) => action.id === "interrupt-nudge")?.effect;
    expect(interrupt).toEqual({ kind: "host", op: "interrupt-nudge-task", arg: taskId });

    supervisor.hostOps.runHostOp(
      interrupt as { kind: "host"; op: "interrupt-nudge-task"; arg: string },
    );
    await tick();
    await tick();
    expect(
      tasks
        .timeline(taskId)
        .some((event) => event.kind === "interrupted" && event.actor === "captain"),
    ).toBe(true);
    expect(
      tasks.timeline(taskId).some((event) => event.kind === "steered" && event.actor === "captain"),
    ).toBe(true);
    const steer = tasks
      .timeline(taskId)
      .find((event) => event.kind === "steered" && event.actor === "captain");
    expect(JSON.stringify(steer)).toContain("The captain interrupted your turn");
    expect(JSON.stringify(steer)).toContain("no result from");
    const backlog = actions.find((action) => action.id === "backlog")?.effect;
    expect(backlog).toEqual({ kind: "host", op: "backlog-task", arg: taskId });
    supervisor.hostOps.runHostOp(backlog as { kind: "host"; op: "backlog-task"; arg: string });
    await tick();
    expect(tasks.get(taskId)?.backlogSince).toBeTruthy();
    expect(actions.find((action) => action.id === "discard")?.effect).toEqual({
      kind: "settle",
      mode: "discard",
    });
  });

  it("settles the task as discarded when the card's Discard is pressed", async () => {
    const { at, cards, supervisor, taskId } = await quietTurn();
    await at(21);
    await at(51);
    await at(81);
    const settle = vi.spyOn(supervisor.settling.settle, "reportCardSettle");
    supervisor.cardActions.act(stallCardId(taskId), "discard");
    await tick();
    expect(settle).toHaveBeenCalledWith(taskId, "discard", undefined, undefined);
    expect(cards().map((card) => card.id)).not.toContain(stallCardId(taskId));
  });

  it("folds the two-hour wake in: a running job silences the ladder for two hours, then it climbs", async () => {
    const jobStart = Date.now();
    const { at, wakes, ops } = await quietTurn({
      hasRunningJobs: () => true,
      oldestRunningJob: () => ({ jobId: "j1", command: "pnpm test:phone", startedAt: jobStart }),
    });
    await at(100);
    expect(wakes()).toHaveLength(0);
    await at(121);
    expect(wakes()).toHaveLength(1);
  });
});

describe("a hold on a running turn", () => {
  it("pauses the repeat and the card until its time, then wakes once and goes on", async () => {
    const { at, wakes, cards, ops, supervisor, taskId, start } = await quietTurn();
    await at(21);
    vi.setSystemTime(start + 22 * MIN);
    const held = await supervisor.holdRules.hold(taskId, {
      until: start + 95 * MIN,
      reason: "the bench ends by then",
    });
    expect(held.ok).toBe(true);
    expect(held.text).toContain("No repeat wake or stall card comes before then");

    await at(51);
    await at(81);
    expect(wakes()).toHaveLength(1);
    expect(cards()).toEqual([]);

    await at(96);
    const missed = ops.filter((line) => line.includes("you held"));
    expect(missed).toHaveLength(1);
    expect(missed[0]).toContain("the bench ends by then");
    await at(97);
    expect(ops.filter((line) => line.includes("you held"))).toHaveLength(1);
    // Thirty minutes after the missed wake the ladder goes on to the card.
    expect(cards()).toEqual([]);
    await at(127);
    expect(cards()).toHaveLength(1);
  });

  it("lifts with null, and refuses a past time, a missing reason and an event", async () => {
    const { at, supervisor, taskId, start, wakes } = await quietTurn();
    await at(21);
    vi.setSystemTime(start + 22 * MIN);
    const past = await supervisor.holdRules.hold(taskId, { until: start + 10 * MIN, reason: "x" });
    expect(past).toMatchObject({ ok: false });
    expect(past.text).toContain("already passed");
    const blank = await supervisor.holdRules.hold(taskId, { until: start + 90 * MIN, reason: " " });
    expect(blank.ok).toBe(false);
    const onEvent = await supervisor.holdRules.hold(taskId, {
      until: start + 90 * MIN,
      reason: "x",
      onEvent: { integration: "github", event: "pull_request" },
    });
    expect(onEvent.ok).toBe(false);
    expect(onEvent.text).toContain("time alone");

    expect(
      (await supervisor.holdRules.hold(taskId, { until: start + 90 * MIN, reason: "a download" }))
        .ok,
    ).toBe(true);
    const lifted = await supervisor.holdRules.hold(taskId, null);
    expect(lifted).toMatchObject({ ok: true });
    await at(51);
    expect(wakes()).toHaveLength(1);
    await at(52 + 30);
    expect(wakes()).toHaveLength(2);
  });

  it("keeps the first wake and the timeline note while the turn is held", async () => {
    const { at, wakes, supervisor, taskId, start, tasks } = await quietTurn();
    vi.setSystemTime(start + MIN);
    expect(
      (await supervisor.holdRules.hold(taskId, { until: start + 120 * MIN, reason: "the bench" }))
        .ok,
    ).toBe(true);
    await at(11);
    expect(
      tasks.timeline(taskId).some((event) => JSON.stringify(event).includes("quiet for 11")),
    ).toBe(true);
    await at(21);
    expect(wakes()).toHaveLength(1);
  });

  it("ends the hold with no wake when the turn sent an event just before the held time", async () => {
    const { at, ops, cards, crewmate, supervisor, taskId, start } = await quietTurn();
    await at(21);
    vi.setSystemTime(start + 22 * MIN);
    await supervisor.holdRules.hold(taskId, { until: start + 95 * MIN, reason: "the bench" });
    vi.setSystemTime(start + 94 * MIN);
    crewmate.emit({ type: "assistant_delta", taskId, text: "still going" });
    await tick();
    await at(96);
    expect(ops.filter((line) => line.includes("you held"))).toHaveLength(0);
    expect(cards()).toEqual([]);
  });

  it("clears the hold when the turn ends, so hold null reaches the task's own hold", async () => {
    const { at, crewmate, supervisor, taskId, start } = await quietTurn();
    await at(21);
    vi.setSystemTime(start + 22 * MIN);
    await supervisor.holdRules.hold(taskId, { until: start + 95 * MIN, reason: "the bench" });
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    expect(supervisor.watch.liftTurnHold(taskId)).toBe(false);
    const lifted = await supervisor.holdRules.hold(taskId, null);
    expect(lifted.text).not.toContain("running turn");
  });

  it("raises no stall card while a decision card of the task waits on the captain", async () => {
    const { at, cards, supervisor, taskId } = await quietTurn();
    await at(21);
    await at(51);
    supervisor.cards.hostCards.raiseHostCard({
      id: "card-host-consent",
      taskId,
      title: "Add a panel",
      meta: "panels",
      body: "<p>Add it?</p>",
      actions: [{ id: "add", label: "Add", effect: { kind: "host", op: "add-plugin", arg: "p" } }],
    });
    await tick();
    await at(81);
    expect(cards().map((card) => card.id)).not.toContain(stallCardId(taskId));
  });

  it("does not pause the work-stopped wake", async () => {
    const ended = (now: number, start: number): TaskWork => {
      const endedAt = start + 5 * MIN;
      return {
        programs: ["bash"],
        windowMs: 10 * MIN,
        cpuCores: 0.003,
        quietMs: 0,
        ...(now >= endedAt
          ? { lastEnded: { name: "node", agoMs: now - endedAt, livedMs: 22 * MIN } }
          : {}),
      };
    };
    let start = 0;
    let clock = 0;
    const {
      at,
      ops,
      supervisor,
      taskId,
      start: began,
    } = await quietTurn({
      taskWork: () => ended(clock, start),
    });
    start = began;
    vi.setSystemTime(start + MIN);
    expect(
      (await supervisor.holdRules.hold(taskId, { until: start + 120 * MIN, reason: "the bench" }))
        .ok,
    ).toBe(true);
    clock = start + 16 * MIN;
    await at(16);
    expect(ops.filter((line) => line.includes("work beside"))).toHaveLength(1);
  });
});
