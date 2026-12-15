import { describe, expect, it, vi } from "vitest";
import { CardChoiceUnavailableError } from "../src/core/orchestrator/cardActions";
import { firstmateFailureCard } from "../src/core/orchestrator/hostCards";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../src/core/storage/inboxStore";
import type { DaybreakRequestFailure } from "../src/shared/daybreak";
import { daybreakFailureText } from "../src/shared/daybreakWords";
import { deferred } from "./helpers/deferred";
import {
  type FakeSession,
  fakeClockEachTest,
  fakeSession,
  setup,
  tick,
} from "./helpers/firstmateHarness";

// The accepted Daybreak rule stops automatic recovery, including direct captain input after restart.
// The typed request facts come from the real Pi hosted-search failure fixture.
const failure: DaybreakRequestFailure = {
  requestId: "7b67db20-c47b-48f1-b50e-3e895aec7ccf",
  accountId: "acct-codex",
  model: { provider: "openai-codex", id: "gpt-6.1-sol" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed",
  failure: "unconfirmed",
};

fakeClockEachTest();

function world(db?: ReturnType<typeof setup>["db"]) {
  const t = setup({
    db,
    session: fakeSession(failure.model),
    availableModels: () => [failure.model],
  });
  return { ...t, inbox: new InboxStore(t.db) };
}

async function failTurn(session: FakeSession, request = failure): Promise<void> {
  session.emit({
    type: "turn_failed",
    taskId: "firstmate",
    error: daybreakFailureText(request.failure),
    daybreakFailure: request,
  });
  session.emit({ type: "turn_end", taskId: "firstmate" });
  session.emit({ type: "turn_closed" });
  session.resolveNextPrompt();
  await tick();
}

describe("firstmate Daybreak admission", () => {
  it.each(["matching", "stale"] as const)(
    "restores current recovery from a %s saved failure card",
    (identity) => {
      const saved = {
        ...firstmateFailureCard(
          "EIO: i/o error, write",
          identity === "matching" ? failure.requestId : "ef7a61e8-25a3-4d57-a447-ad7d40f8d7e4",
        ),
        createdAt: Date.now(),
      };
      const t = setup({
        seedCards: [saved],
        beforeBoot: ({ db }) =>
          new InboxStore(db).holdDaybreak(FIRSTMATE_RECIPIENT, {
            failure,
            sessionId: "pi-before-restart",
          }),
      });
      const card = t.supervisor.cards.get(saved.id);
      expect(card?.actions[0]?.effect).toEqual({
        kind: "host",
        op: "retry-firstmate",
        arg: failure.requestId,
      });
      if (identity === "matching") expect(card?.body).toBe(saved.body);
      else expect(card?.body).toContain(daybreakFailureText(failure.failure));
      expect(t.specs).toHaveLength(0);
      expect(new InboxStore(t.db).daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(failure);
    },
  );

  it("settles an inbox-delivered failure without adding a provider retry or spending its attempt", async () => {
    const t = world();
    const id = t.inbox.enqueue(
      FIRSTMATE_RECIPIENT,
      "The requested check finished.",
      "check-finished",
      "agent",
    );
    t.agent.pokeInbox();
    await tick();
    expect(t.session.prompts).toHaveLength(1);
    await failTurn(t.session);
    expect(t.inbox.allFor(FIRSTMATE_RECIPIENT)).toEqual([
      expect.objectContaining({
        id,
        attempts: 0,
        failures: 0,
        deliveredAt: null,
        nextAttemptAt: null,
      }),
    ]);
    expect(t.inbox.pending(FIRSTMATE_RECIPIENT)).toEqual([]);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    t.agent.pokeInbox();
    await tick();
    expect(t.session.prompts).toHaveLength(1);
  });

  it("binds Retry to the shown failure and waits for the old session to close", async () => {
    const old = fakeSession(failure.model);
    const next = fakeSession(failure.model);
    const closed = deferred<void>();
    old.closed = () => closed.promise;
    let opens = 0;
    const t = setup({
      session: old,
      availableModels: () => [failure.model],
      piSeat: async () => (++opens === 1 ? old : next),
    });
    const inbox = new InboxStore(t.db);
    try {
      await t.agent.converse("Find the Electron BrowserWindow documentation.");
      await failTurn(old);
      const card = t.cards().find((entry) => entry.id === "card-fm-turn-failure");
      const action = card?.actions[0];
      if (!card || !action) throw new Error("The failure must offer Retry.");
      expect(action.effect).toEqual({
        kind: "host",
        op: "retry-firstmate",
        arg: failure.requestId,
      });
      for (const arg of [undefined, "a-stale-request"])
        expect(() =>
          t.supervisor.hostOps.runHostOp({ kind: "host", op: "retry-firstmate", arg }),
        ).toThrow(CardChoiceUnavailableError);
      t.supervisor.cardActions.act(card.id, action.id);
      await tick();
      expect(old.dispose).toHaveBeenCalledTimes(1);
      expect(opens).toBe(1);
      expect(inbox.daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(failure);
      expect(() =>
        t.supervisor.hostOps.runHostOp({
          kind: "host",
          op: "retry-firstmate",
          arg: failure.requestId,
        }),
      ).toThrow(CardChoiceUnavailableError);
      closed.resolve();
      await tick();
      expect(inbox.daybreakHold(FIRSTMATE_RECIPIENT)).toBeUndefined();
      expect(opens).toBe(2);
      expect(next.prompts).toHaveLength(1);
      expect(next.prompts[0]).toContain("Find the Electron BrowserWindow documentation.");
      const later = { ...failure, requestId: "ef7a61e8-25a3-4d57-a447-ad7d40f8d7e4" };
      await failTurn(next, later);
      expect(t.cards().find((entry) => entry.id === card.id)?.actions[0]?.id).not.toBe(action.id);
      expect(() => t.supervisor.cardActions.act(card.id, action.id)).toThrow(
        CardChoiceUnavailableError,
      );
      expect(inbox.daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(later);
      expect(next.prompts).toHaveLength(1);
    } finally {
      closed.resolve();
    }
  });

  it("keeps the hold and reoffers Retry when the old session cannot close", async () => {
    const t = world();
    const closed = deferred<void>();
    t.session.closed = () => closed.promise;
    try {
      await t.agent.converse("Find the Electron BrowserWindow documentation.");
      await failTurn(t.session);
      const card = t.cards().find((entry) => entry.id === "card-fm-turn-failure");
      const action = card?.actions[0];
      if (!card || !action) throw new Error("The failure must offer Retry.");
      t.supervisor.cardActions.act(card.id, action.id);
      closed.reject(new Error("EIO: i/o error, write"));
      await tick();
      expect(t.inbox.daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(failure);
      expect(t.specs).toHaveLength(1);
      const retry = t.cards().find((entry) => entry.id === card.id);
      expect(retry?.body).toContain("EIO: i/o error, write");
      expect(retry?.actions[0]?.effect).toEqual({
        kind: "host",
        op: "retry-firstmate",
        arg: failure.requestId,
      });
      const again = retry?.actions[0];
      if (!again) throw new Error("The closure failure must reoffer Retry.");
      t.supervisor.cardActions.act(card.id, again.id);
      await tick();
      expect(t.inbox.daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(failure);
      expect(t.specs).toHaveLength(1);
    } finally {
      closed.resolve();
    }
  });
  it("waits for the failed session even when another owner already detached it", async () => {
    const t = world();
    const closed = deferred<void>();
    t.session.closed = () => closed.promise;
    try {
      await t.agent.converse("Find the Electron BrowserWindow documentation.");
      await failTurn(t.session);
      const releasing = t.agent.releaseConversation();
      const card = t.cards().find((entry) => entry.id === "card-fm-turn-failure");
      const action = card?.actions[0];
      if (!card || !action) throw new Error("The failure must offer Retry.");
      t.supervisor.cardActions.act(card.id, action.id);
      await tick();
      expect(t.inbox.daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(failure);
      expect(t.specs).toHaveLength(1);
      closed.resolve();
      await releasing;
      await tick();
      expect(t.inbox.daybreakHold(FIRSTMATE_RECIPIENT)).toBeUndefined();
    } finally {
      closed.resolve();
      await tick();
    }
  });

  it("keeps a persisted stop through boot, direct input, account refresh and timer wakes", async () => {
    const first = world();
    first.inbox.holdDaybreak(FIRSTMATE_RECIPIENT, {
      failure,
      sessionId: "pi-before-restart",
    });
    await first.agent.dispose();
    const reopened = world(first.db);
    expect(reopened.supervisor.cards.get("card-fm-turn-failure")?.actions[0]?.effect).toEqual({
      kind: "host",
      op: "retry-firstmate",
      arg: failure.requestId,
    });
    await reopened.agent.converse("Keep the failed search for my review.");
    expect(reopened.events).toContainEqual(
      expect.objectContaining({
        type: "firstmate_reply",
        eligibility: "queued",
        text: "Your message is saved. Review this account’s Daybreak Blue setting, then retry from the failure card.",
      }),
    );
    reopened.agent.onQuotaRefreshed();
    reopened.agent.onCutOffChanged();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    reopened.agent.pokeInbox();
    await tick();
    expect(reopened.cards()).toContainEqual(
      expect.objectContaining({
        id: "card-fm-turn-failure",
        actions: expect.arrayContaining([
          expect.objectContaining({
            effect: { kind: "host", op: "retry-firstmate", arg: failure.requestId },
          }),
        ]),
      }),
    );
    expect(reopened.specs).toHaveLength(0);
    expect(reopened.session.prompts).toHaveLength(0);
    expect(reopened.inbox.daybreakHold(FIRSTMATE_RECIPIENT)?.failure).toEqual(failure);
    expect(reopened.inbox.allFor(FIRSTMATE_RECIPIENT)).toEqual([
      expect.objectContaining({ origin: "captain", deliveredAt: null }),
    ]);
  });

  it("persists the first typed failure before settling a live turn and keeps later words pending", async () => {
    const t = world();
    await t.agent.converse("Find the Electron BrowserWindow documentation.");
    t.session.emit({
      type: "turn_failed",
      taskId: "firstmate",
      error: daybreakFailureText("unconfirmed"),
      daybreakFailure: failure,
    });
    expect(t.inbox.daybreakHold(FIRSTMATE_RECIPIENT)).toMatchObject({
      failure,
      sessionId: t.session.sessionId,
    });
    t.session.emit({ type: "turn_end", taskId: "firstmate" });
    t.session.emit({ type: "turn_closed" });
    t.session.resolveNextPrompt();
    await tick();
    await t.agent.converse("Do not discard the partial findings.");
    vi.setSystemTime(Date.now() + 60 * 60_000);
    t.agent.pokeInbox();
    await tick();
    expect(t.session.prompts).toHaveLength(1);
    expect(t.session.steers).toHaveLength(0);
    expect(t.inbox.pending(FIRSTMATE_RECIPIENT)).toEqual([]);
    expect(t.inbox.allFor(FIRSTMATE_RECIPIENT)).toHaveLength(2);
    expect(t.cards()).toContainEqual(expect.objectContaining({ id: "card-fm-turn-failure" }));
  });
});
