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
    const askId = () => f.tasks.capture.repliesWaiting(cardId).at(-1)?.id;
    const tool = (name: string, args: Record<string, unknown>) =>
      toolsOf(f.specs).get(name)?.execute(name, args);
    return { ...f, f, cardId, reply, sent, turn, askId, tool };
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
    await h.tool("spawn_crewmate", {
      title: "Try both on a phone",
      goal: "Say which reads first on a phone",
      user_words: "Can you ask a crewmate to try both on a phone first?",
      ask_id: h.askId(),
    });
    await finish(h.f, "A crewmate is on it.");
    const work = h.tasks.list().find((task) => task.title === "Try both on a phone");
    expect(work?.status).toBe("active");
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    await tick();
    await h.turn("its author's");

    const moved = h.supervisor.hostOps.moveToBacklog(work?.id ?? "", {
      actor: "captain",
      via: "task-card",
      decision: null,
    });
    expect(moved.ok).toBe(true);
    await h.turn("the captain's");
  });

  it.each([
    ["on-request", "the captain's"],
    ["when-ready", "its author's"],
  ])("a reply that only filed %s work behind a running task is %s turn", async (start, whose) => {
    const h = await replied();
    seedTask(h.tasks, { id: "ahead", title: "Print the captions", status: "running" });
    await h.tool("create_task", {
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
    const askId = h.askId() ?? "";
    h.session.abort = async (failure?: string) => {
      h.session.emitTurnFailed(failure ?? "Request was aborted.");
      h.session.resolveNextPrompt();
    };
    await h.agent.stop.interrupt(h.agent.stop.interruptible()?.id ?? "");
    await h.turn("the captain's");
    expect(h.agent.stop.tryAgain(askId)).toBe(true);
    await h.turn("its author's");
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
    const turn = () => turnOf(h.cards().find((card) => card.taskId === taskId));
    expect(turn()).toBe("the captain's");
    clock.now += minutes(1);
    const cardId = h.cards().find((card) => card.taskId === taskId)?.id ?? "";
    h.supervisor.cardActions.replyToCard(cardId, "How long does it take?");
    await settle();
    return { ...h, taskId, turn, endTurn };
  }

  it("asks again once its task goes back to the backlog with no answer", async () => {
    const h = await replied();
    expect(h.turn()).toBe("its author's");
    await h.endTurn();
    expect(h.turn()).toBe("its author's");
    clock.now += minutes(1);
    const moved = h.supervisor.hostOps.moveToBacklog(h.taskId, {
      actor: "captain",
      via: "task-card",
      decision: null,
    });
    expect(moved.ok).toBe(true);
    await settle();
    expect(h.turn()).toBe("the captain's");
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
    // The nudge and both of the first mate's wakes go out, then the app's own card.
    for (const wait of [10, 20, 50]) expect(await at(minutes(wait))).toBe("its author's");
    expect(await at(minutes(80))).toBe("the captain's");
  });
});
