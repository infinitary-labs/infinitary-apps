/**
 * #1244: a card the captain replied under stops asking them while its author
 * works on the reply. Once nobody works on it any more and no answer came, it
 * asks them again (docs/card-threads.md, "A reply nobody answers"). Each case
 * runs the real first mate or crew over a real record, and reads whose turn
 * the card is on the stack every window and phone is sent.
 */

import { authorOwesAnswer, isReadyDecision } from "@shared/cardStanding";
import type { Card } from "@shared/cards";
import { nowGroupOf } from "@shared/nowPanel";
import type { RequiredAction } from "@shared/requiredActions";
import type { TaskView } from "@shared/tasks";
import { presentTask } from "@shared/taskWaiting";
import { describe, expect, it, vi } from "vitest";
import { fakeCrewmate, intentOf } from "../../../tests/helpers/crewHarness";
import { finish } from "../../../tests/helpers/firstmateDeliveryHarness";
import {
  drained,
  fakeClockEachTest,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import {
  idleLadderHarness,
  minutes,
  settle,
  wakesThroughInbox,
} from "../../../tests/helpers/idleLadderHarness";
import { seedTask } from "../tasks/seedTask";
import { CardChoiceUnavailableError } from "./cardActions";

// What the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

const turnOf = (card: Card | undefined) => {
  if (!card) return "gone";
  if (authorOwesAnswer(card)) return "its author's";
  return isReadyDecision(card) ? "the captain's" : "nobody's";
};

describe("a reply under the first mate's own card", () => {
  async function replied(text = "Can you ask a crewmate to try both on a phone first?") {
    const f = setup({ silent: true });
    const cardId = f.supervisor.addFirstmateCard({
      title: "Lead with the caption, or the chips?",
      body: "<p>Either can be the first thing you read.</p>",
      actions: [
        { id: "caption", label: "Lead with the caption", default: true },
        { id: "chips", label: "Lead with the chips" },
      ],
    });
    vi.advanceTimersByTime(60_000);
    const reply = async (words: string) => {
      const served = f.session.prompts.length;
      const line = f.supervisor.cardActions.replyToCard(cardId, words);
      await drained(f.session, served + 1);
      return line;
    };
    await reply(text);
    const sent = () => f.cards().find((card) => card.id === cardId);
    /** Whose turn the last stack sent out says it is. */
    const turn = (whose: string) => vi.waitFor(() => expect(turnOf(sent())).toBe(whose));
    /** The same, once everything already under way has had a minute to move the card. */
    const stays = async (whose: string) => {
      await vi.advanceTimersByTimeAsync(60_000);
      await tick();
      await turn(whose);
    };
    const askId = () => f.tasks.capture.listAsks().at(-1)?.id;
    const tool = (name: string, args: Record<string, unknown>) =>
      toolsOf(f.specs).get(name)?.execute(name, args);
    const working = async () => {
      await vi.waitFor(() => expect(f.crewSpecs).toHaveLength(1));
      await tick();
    };
    const startsWork = async () => {
      await tool("spawn_crewmate", {
        constraints: [{ kind: "read-only" }],
        title: "Try both on a phone",
        goal: "Say which reads first on a phone",
        user_words: "Can you ask a crewmate to try both on a phone first?",
        ask_id: askId(),
      });
      await working();
    };
    const asksCrewmate = async () => {
      seedTask(f.tasks, {
        id: "chips",
        title: "Draw the chips",
        status: "idle",
        sessionFile: "/tmp/chips.jsonl",
      });
      await tool("steer_crewmate", {
        task_id: "chips",
        message: "Did the chips ever read first on a phone?",
      });
      await working();
    };
    const toBacklog = (title: string) => {
      const work = f.tasks.list().find((task) => task.title === title);
      expect(work?.status).toBe("active");
      const moved = f.supervisor.hostOps.moveToBacklog(work?.id ?? "", {
        actor: "captain",
        via: "task-card",
        decision: null,
      });
      expect(moved.ok).toBe(true);
    };
    const stop = async () => {
      f.session.abort = async (failure?: string) => {
        f.session.emitTurnFailed(failure ?? "Request was aborted.");
        f.session.resolveNextPrompt();
      };
      await f.agent.stop.interrupt(f.agent.stop.interruptible()?.id ?? "");
    };
    const tryAgain = () => f.agent.stop.tryAgain(askId() ?? "");
    return {
      ...f,
      f,
      cardId,
      reply,
      sent,
      turn,
      stays,
      askId,
      tool,
      startsWork,
      asksCrewmate,
      toBacklog,
      stop,
      tryAgain,
    };
  }

  it("asks again once the first mate's turn ends on words that answer nothing, and stops once it is answered", async () => {
    const h = await replied();
    await h.turn("its author's");
    await finish(h.f, "I will look into it.");
    await h.turn("the captain's");
    expect(h.sent()).toMatchObject({ awaiting: "answer", unanswered: true });

    await h.reply("Look into it how?");
    await h.turn("its author's");
    await h.tool("emit_card", {
      id: h.cardId,
      title: "Lead with the caption, or the chips?",
      reply: "I read both on a phone, and the caption reads first.",
      answers_message: h.supervisor.cards.thread(h.cardId).messages.at(-1)?.id,
    });
    await finish(h.f, "");
    await h.turn("the captain's");
    expect(h.sent()?.awaiting).toBeUndefined();
    expect(h.sent()).not.toHaveProperty("unanswered");
  });

  it("stays the first mate's while work the reply started runs, however long, and asks again once that work rests in the backlog", async () => {
    const h = await replied();
    await h.startsWork();
    await finish(h.f, "A crewmate is on it.");
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    await h.stays("its author's");
    h.toBacklog("Try both on a phone");
    await h.turn("the captain's");
  });

  it.each([
    ["on-request", "the captain's"],
    ["when-ready", "its author's"],
  ])("a reply that only filed %s work behind a running task is %s turn", async (start, whose) => {
    const h = await replied();
    seedTask(h.tasks, { id: "ahead", title: "Print the captions", status: "running" });
    await h.tool("create_task", {
      constraints: [{ kind: "read-only" }],
      title: "Try both on a phone",
      goal: "Say which reads first on a phone",
      blocked_by: ["ahead"],
      start_policy: start,
      ask_id: h.askId(),
    });
    expect(h.tasks.list().find((task) => task.title === "Try both on a phone")?.status).toBe(
      "open",
    );
    await finish(h.f, "I filed it.");
    await h.turn(whose);
  });

  it("asks again when the captain stops the first mate's turn on it, and is the first mate's again on Try again", async () => {
    const h = await replied();
    await h.stop();
    await h.turn("the captain's");
    expect(h.tryAgain()).toBe(true);
    await h.turn("its author's");
  });

  // Stop ends the first mate's turn, never the crewmate it had already put on the reply.
  it.each([
    ["it started", "startsWork", "Try both on a phone", false],
    ["it asked a question", "asksCrewmate", "Draw the chips", false],
    ["it started, once the captain pressed Try again", "startsWork", "Try both on a phone", true],
  ] as const)(
    "stays the first mate's after the captain stops its turn while a crewmate %s works on, and asks again once that rests",
    async (_, puts, title, again) => {
      const h = await replied();
      await h[puts]();
      await h.stop();
      if (again) {
        const served = h.session.prompts.length;
        expect(h.tryAgain()).toBe(true);
        await drained(h.session, served + 1);
        await finish(h.f, "A crewmate is on it.");
      }
      await h.stays("its author's");
      h.toBacklog(title);
      await h.turn("the captain's");
    },
  );

  it("asks again when only the work of a reply on an earlier opening of the card runs on", async () => {
    const h = await replied();
    await h.startsWork();
    await h.tool("close_card", { card_id: h.cardId, reason: "The phone check decides it." });
    await finish(h.f, "A crewmate is on it.");
    h.supervisor.addFirstmateCard({
      id: h.cardId,
      title: "Lead with the caption after all?",
      body: "<p>The phone check runs on.</p>",
      actions: [
        { id: "caption", label: "Lead with the caption", default: true },
        { id: "chips", label: "Lead with the chips" },
      ],
    });
    await h.turn("the captain's");
    await h.reply("Which would you pick?");
    await h.turn("its author's");
    await finish(h.f, "I will look into it.");
    await h.stays("the captain's");
  });

  // A /feedback line asks the card's author nothing (docs/feedback.md).
  it("asks again when only the work of a feedback request typed under the card runs", async () => {
    const h = await replied();
    await finish(h.f, "I will look into it.");
    await h.turn("the captain's");
    await h.reply("/feedback The chips are hard to tap");
    await h.startsWork();
    await finish(h.f, "I started the report.");
    await h.stays("the captain's");
  });

  it("leaves a card its reply took off the stage with its author, since the captain cannot reach it", async () => {
    const h = await replied();
    await finish(h.f, "I will look into it.");
    await h.turn("the captain's");
    const card = h.supervisor.cards.get(h.cardId) as Card;
    expect(h.supervisor.cards.replyUnanswered(card)).toBe(true);
    // A card an older version sent away on a reply carries no stamp (`onStage`).
    const { sentBackAt: _stamp, ...offStage } = card;
    expect(h.supervisor.cards.replyUnanswered(offStage)).toBe(false);
  });

  it("reads each task once, however many waits lead to it", async () => {
    const h = await replied();
    const waits = Array.from({ length: 8 }, (_, step) => [`${step}-a`, `${step}-b`]);
    for (const [step, ids] of waits.entries())
      for (const id of ids)
        seedTask(h.tasks, {
          id,
          title: `Caption step ${id}`,
          status: "queued",
          startPolicy: step === 0 ? "on-request" : "when-ready",
          blockedBy: waits[step - 1] ?? [],
        });
    await h.tool("create_task", {
      constraints: [{ kind: "read-only" }],
      title: "Try both on a phone",
      goal: "Say which reads first on a phone",
      blocked_by: waits.at(-1),
      start_policy: "when-ready",
      ask_id: h.askId(),
    });
    await finish(h.f, "I filed it.");
    await h.turn("the captain's");
    const read = vi.spyOn(h.tasks.graph, "openChildren");
    h.supervisor.cards.taskSnapshot();
    const steps = read.mock.calls.map(([id]) => id).filter((id) => waits.flat().includes(id));
    expect(steps.sort()).toEqual(waits.flat());
  });
});

describe("a reply under a step only the captain can take", () => {
  const STEP: RequiredAction = {
    id: "tell-reporter",
    target: "the community chat",
    title: "Tell the reporter the fix is in a release",
    consequence: "Until then the reporter does not know the fix shipped.",
    instructions: ["Reply in the reporter's thread with the release's name."],
    criterion: "The reporter has the release's name.",
    prerequisites: [],
    completion: { kind: "manual", label: "I told them" },
  };

  it("refuses Done only while the first mate works on the reply, and lists under Waiting on you once nobody does", async () => {
    const f = setup({ silent: true });
    seedTask(f.tasks, { id: "fix", title: "Fix the negative reading", status: "completed" });
    f.tasks.delivery.declareRequiredActions(
      "fix",
      { cardId: "card-fix-1", offerId: "offer-1", actions: [STEP] },
      true,
    );
    await f.supervisor.watch.sweepGates(Date.now());
    const step = f.tasks.listOpen().find((row) => row.delivery?.captainAction);
    const card = () => f.supervisor.cards.snapshot().find((shown) => shown.taskId === step?.id);
    const cardId = card()?.id ?? "";
    const row = () =>
      nowGroupOf(
        presentTask(
          {
            id: step?.id,
            status: "open",
            requiredAction: { cardId, state: "ready" },
            flags: { blocked: false, held: true, needsYou: true, ready: false },
          } as TaskView,
          f.supervisor.cards.snapshot(),
        ),
      );
    expect(row()).toBe("waiting");

    f.supervisor.cardActions.replyToCard(cardId, "Their thread is closed.");
    await drained(f.session, 1);
    expect(row()).toBe("working");
    expect(() => f.supervisor.cardActions.act(cardId, "confirm")).toThrow(
      CardChoiceUnavailableError,
    );
    await finish(f, "I will find another way to reach them.");
    await vi.waitFor(() => expect(row()).toBe("waiting"));
    f.supervisor.cardActions.act(cardId, "confirm");
    expect(f.tasks.get(step?.id ?? "")?.status).toBe("done");
  });
});

describe("a reply under a crewmate's card", () => {
  const { clock, clockedSetup } = idleLadderHarness();

  async function replied() {
    const crewmate = fakeCrewmate();
    const h = wakesThroughInbox(clockedSetup(crewmate));
    const { taskId } = await h.supervisor.intake.commission({
      title: "Run the Windows check",
      intent: intentOf("run the Windows check, asking me first"),
    });
    await settle();
    const endTurn = async () => {
      clock.now += minutes(1);
      crewmate.emit({ type: "turn_end", taskId });
      crewmate.finishPrompt();
      await settle();
    };
    h.specs.at(-1)?.onCard?.({
      title: "Run the Windows check on your runner?",
      body: "<p>The check runs on your Windows runner.</p>",
      actions: [
        { id: "run", label: "Run it", default: true },
        { id: "wait", label: "Not now" },
      ],
    });
    await endTurn();
    const cardId = h.cards().find((card) => card.taskId === taskId)?.id ?? "";
    // By its own id: the app may put a card of its own on the same task.
    const turn = () => turnOf(h.cards().find((card) => card.id === cardId));
    expect(turn()).toBe("the captain's");
    clock.now += minutes(1);
    h.supervisor.cardActions.replyToCard(cardId, "How long does it take?");
    await settle();
    const toBacklog = async () => {
      clock.now += minutes(1);
      const moved = h.supervisor.hostOps.moveToBacklog(taskId, {
        actor: "captain",
        via: "task-card",
        decision: null,
      });
      expect(moved.ok).toBe(true);
      await settle();
    };
    return { ...h, taskId, cardId, turn, endTurn, toBacklog };
  }

  it("asks again once its task goes back to the backlog with no answer", async () => {
    const h = await replied();
    expect(h.turn()).toBe("its author's");
    await h.endTurn();
    expect(h.turn()).toBe("its author's");
    await h.toBacklog();
    expect(h.turn()).toBe("the captain's");
  });

  it("asks again in the version the captain replied under, on every list of cards, while a revision that answers nothing is held", async () => {
    const h = await replied();
    h.specs.at(-1)?.onCard?.({
      id: h.cardId,
      title: "Run the six-minute Windows check on your runner?",
      body: "<p>The check runs on your Windows runner for about six minutes.</p>",
      actions: [
        { id: "run", label: "Run it", default: true },
        { id: "wait", label: "Not now" },
      ],
      reply: "Timing it on the runner first.",
      interim: true,
    });
    await h.endTurn();
    await h.toBacklog();
    const { cards } = h.supervisor;
    for (const list of [cards.snapshot(), cards.taskSnapshot()])
      expect(list.find((card) => card.id === h.cardId)).toMatchObject({
        title: "Run the Windows check on your runner?",
        awaiting: "answer",
        unanswered: true,
      });
  });

  it("asks again once the app's reminders to its crewmate and first mate ran out", async () => {
    const h = await replied();
    await h.endTurn();
    const idleSince = h.tasks.get(h.taskId)?.idleSince ?? 0;
    const at = async (ms: number) => {
      clock.now = idleSince + ms;
      h.supervisor.watch.reconcileIdle(clock.now);
      await settle();
      return h.turn();
    };
    // The nudge starts a turn that answers nothing. Both of the first mate's wakes follow, then the app's own card.
    expect(await at(minutes(10))).toBe("its author's");
    await h.endTurn();
    for (const wait of [20, 50]) expect(await at(minutes(wait))).toBe("its author's");
    expect(await at(minutes(80))).toBe("the captain's");
  });
});
