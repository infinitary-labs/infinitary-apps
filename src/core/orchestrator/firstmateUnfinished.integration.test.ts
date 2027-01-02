import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  type Reply,
  startStubApi,
  writeAnthropicText,
  writeAnthropicTextStart,
} from "../../../tests/helpers/anthropicDialect";
import { claudeSeatBox, seatBoxesFlushed } from "../../../tests/helpers/claudeSeatHarness";
import {
  chatFrame,
  customChatText,
  sendCustomStream,
} from "../../../tests/helpers/customApiDialect";
import { setup } from "../../../tests/helpers/firstmateHarness";
import { piStubRuntime } from "../../../tests/helpers/piStubRuntime";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { resetStoreLeasesForTest } from "../claude/claudeStoreLease";
import { fixture, input, vault } from "../pi/customApiAccountsFixture";
import { createPiSessionFactory } from "../pi/sessionFactory";
import { BoundsWatcher } from "../session/bounds";
import type { SessionFactory, SessionSpec } from "../session/session";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { FIRSTMATE_FAILURE_CARD_ID } from "./hostCards";
import { seatReaches } from "./seatReach";
import { TICK_PERIOD_MS } from "./ticker";

/**
 * Each row of when the first mate goes on by itself and when it stops
 * (docs/firstmate-runaway-hardening.md, point 5; docs/inbox.md, "The honest
 * retry"), on the real agent over the real clients - Pi in process, Pi on a saved
 * custom connection, and the SDK's own Claude client boxed by the seat's
 * harness - against a local stub API that answers, goes silent or is gone. Only the clock is the test's: the
 * bounds, the lane's wait and the computer's sleep read it, and no case waits
 * a limit out.
 */

vi.setConfig({ testTimeout: 30_000 });

const MIN = 60_000;
const silent: Reply = () => {};
/** The connection is lost before any answer. */
const drops: Reply = (_request, res) => res.destroy();

const open: { close(): Promise<void> }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(async () => {
  for (const world of open.splice(0)) await world.close();
  resetStoreLeasesForTest();
  await seatBoxesFlushed();
  vi.useRealTimers();
});
afterAll(() => vi.restoreAllMocks());

type Client = {
  api: {
    requests: { length: number; at(index: number): { raw?: string; body?: unknown } | undefined };
    answer(reply: Reply): void;
    close?(): Promise<void>;
  };
  factory: SessionFactory;
  spec: (given: SessionSpec) => SessionSpec;
  /** The app's own check of this seat's address. */
  reaches: () => Promise<boolean | undefined>;
  /** An answer's first words, with nothing after, and a whole answer, in the client's dialect. */
  begins: Reply;
  answers: Reply;
};

const piFactory = () =>
  createPiSessionFactory({
    agentDir: join(scratchDir("infinitary-tries-pi-"), "agent"),
    runBash: () => {
      throw new Error("The first mate runs no shell here");
    },
  });

const anthropic = {
  begins: (request, res) => {
    beginAnthropicStream(res, 42, request.n);
    writeAnthropicTextStart(res, 0, "Let me see");
  },
  answers: (request, res) => {
    beginAnthropicStream(res, 42, request.n);
    writeAnthropicText(res, 0, "Two are open.");
    finishAnthropicStream(res, "end_turn", 5);
  },
} satisfies Record<string, Reply>;

async function piClient(): Promise<Client> {
  const api = await startStubApi();
  const model = { provider: "fm-contract", id: "stub-1" };
  const runtime = await piStubRuntime(api.url, model);
  return {
    api,
    factory: piFactory(),
    spec: (given) => ({ ...given, binding: { backend: "pi", runtime }, model }),
    reaches: () => seatReaches({ model, backend: "pi", runtime }),
    ...anthropic,
  };
}

async function customClient(): Promise<Client> {
  const api = await fixture();
  const saved = vault().vault;
  const draft = saved.customPrepare(input(api.baseUrl));
  await saved.customCheck(draft.draftId ?? "", "operator-model");
  const account = await saved.customSave(draft.draftId ?? "", false);
  const runtime = await saved.runtimeFor(account.id);
  const model = { provider: account.providerId, id: "operator-model" };
  return {
    api: {
      requests: api.requests,
      answer: (reply) => api.work((res) => reply({ n: 0 } as Parameters<Reply>[0], res)),
    },
    factory: piFactory(),
    spec: (given) => ({
      ...given,
      binding: { backend: "pi", accountId: account.id, runtime },
      model,
    }),
    reaches: () => seatReaches({ model, backend: "pi", runtime }),
    begins: (_request, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(chatFrame({ content: "Let me see" }));
    },
    answers: (_request, res) => sendCustomStream(res, customChatText("Two are open.")),
  };
}

async function claudeClient(): Promise<Client> {
  const api = await startStubApi();
  const box = claudeSeatBox(api);
  const model = { provider: "anthropic-claude", id: "claude-opus-5-5" };
  return {
    api,
    factory: box.sessions,
    spec: (given) => ({
      ...given,
      cwd: box.cwd,
      binding: { backend: "claude", accountId: "acct_claude" },
      model,
      shape: {
        turns: "rolling",
        record: { dir: join(box.home, "firstmate", "claude") },
      },
    }),
    reaches: () => seatReaches({ model, backend: "claude" }, { claudeApiUrl: api.url }),
    ...anthropic,
  };
}

async function world(client: () => Promise<Client>) {
  const { api, factory, spec, reaches, begins, answers } = await client();
  const ticks = new Set<(now: number) => void>();
  const computer = { sleptMs: 0, network: true };
  const clock = {
    now: () => Date.now(),
    sleptMs: () => computer.sleptMs,
    register: (_name: string, _cadenceMs: number, run: (now: number) => void) => {
      ticks.add(run);
      return () => ticks.delete(run);
    },
  };
  const watched = new BoundsWatcher(clock).factory(factory);
  const f = setup({
    silent: true,
    sleptMs: clock.sleptMs,
    providerReaches: async () => computer.network && (await reaches()),
    piSeat: (given) => watched.open(spec(given)),
  });
  const holds = new InboxStore(f.db).holds;
  const failures = () => f.turns.filter((turn) => turn.failed).length;
  const tick = () => {
    for (const run of [...ticks]) run(Date.now());
    f.agent.pokeInbox(true);
  };
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= TICK_PERIOD_MS / 2) {
      vi.setSystemTime(Date.now() + Math.min(left, TICK_PERIOD_MS / 2));
      tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const settled = async (turns: number) => {
    await vi.waitFor(() => expect(f.turns).toHaveLength(turns), { timeout: 20_000, interval: 10 });
    await vi.waitFor(() => expect(f.agent.isBusy()).toBe(false), { timeout: 5_000, interval: 10 });
  };
  /** Time passes until the lane's wait ends and its try starts; a refused one can also end within a step. */
  const untilTry = async () => {
    const before = f.turns.length;
    const started = () => f.agent.isBusy() || f.turns.length > before;
    for (let waited = 0; !started(); waited += TICK_PERIOD_MS / 2) {
      if (waited > 20 * MIN) throw new Error("no try started in 20 minutes");
      await pass(TICK_PERIOD_MS / 2);
    }
  };
  const asked = (requests: number) =>
    vi.waitFor(() => expect(api.requests.length).toBeGreaterThanOrEqual(requests), {
      timeout: 20_000,
      interval: 10,
    });
  open.push({
    close: async () => {
      await f.agent.dispose();
      await api.close?.();
    },
  });
  return {
    ...f,
    api,
    begins,
    answers,
    computer,
    failures,
    pass,
    settled,
    asked,
    untilTry,
    sleep: (ms: number) => {
      computer.sleptMs += ms;
      vi.setSystemTime(Date.now() + ms);
      tick();
    },
    stuck: () => holds.stuck(FIRSTMATE_RECIPIENT) !== undefined,
    /** One turn whose request meets `reply` and stays open until its limit cuts it. */
    cutAt: async (reply: Reply, turn: number) => {
      const before = api.requests.length;
      api.answer(reply);
      if (turn === 1) void f.agent.converse("which tasks are open?");
      else await untilTry();
      await asked(before + 1);
      // The first words reach the client before the limit does.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await pass(6 * MIN);
      await settled(turn);
    },
    /** As the stack holds it: what the views were last sent can be a moment older. */
    card: () => f.supervisor.cards.get(FIRSTMATE_FAILURE_CARD_ID),
  };
}

describe.each([
  ["Pi", piClient],
  ["a custom connection", customClient],
  ["Claude", claudeClient],
] as const)("a first mate through %s", (_name, client) => {
  it("stops after two answers begun and not finished", async () => {
    const t = await world(client);
    await t.cutAt(t.begins, 1);
    expect(t.stuck()).toBe(false);
    await t.cutAt(t.begins, 2);
    expect(t.stuck()).toBe(true);
    const sent = t.api.requests.length;
    await t.pass(40 * MIN);
    expect(t.api.requests).toHaveLength(sent);
    expect(t.card()?.body).toContain("will not try again until you press Retry");
  });

  it("never stops on a provider that takes requests and never begins an answer", async () => {
    const t = await world(client);
    for (const turn of [1, 2, 3]) {
      await t.cutAt(silent, turn);
      expect(t.stuck()).toBe(false);
    }
  });

  it("counts neither an outage between two unfinished answers, nor an answer cut with no internet", async () => {
    const t = await world(client);
    await t.cutAt(t.begins, 1);
    await t.cutAt(silent, 2);
    expect(t.stuck()).toBe(false);
    t.computer.network = false;
    await t.cutAt(t.begins, 3);
    expect(t.stuck()).toBe(false);
    t.computer.network = true;
    await t.cutAt(t.begins, 4);
    expect(t.stuck()).toBe(true);
  });

  it("goes on by itself once the provider answers again after an outage", async () => {
    const t = await world(client);
    t.api.answer(drops);
    void t.agent.converse("which tasks are open?");
    await t.settled(1);
    expect(t.failures()).toBe(1);
    const sent = t.api.requests.length;
    t.computer.network = false;
    await t.pass(MIN);
    expect(t.api.requests).toHaveLength(sent);
    t.computer.network = true;
    t.api.answer(t.answers);
    await t.untilTry();
    await vi.waitFor(() => expect(t.turns.at(-1)?.failed).toBe(false), {
      timeout: 20_000,
      interval: 10,
    });
    expect(t.failures()).toBe(1);
    expect(t.card()).toBeUndefined();
    expect(JSON.stringify(t.api.requests.at(-1))).toContain("which tasks are open?");
  });

  it("waits out a busy provider, however often it says so", async () => {
    const t = await world(client);
    t.api.answer((_request, res) => {
      res.writeHead(529, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "busy" } }),
      );
    });
    void t.agent.converse("which tasks are open?");
    for (const turn of [1, 2, 3]) {
      await t.settled(turn);
      expect(t.failures()).toBe(turn);
      expect(t.stuck()).toBe(false);
      if (turn < 3) await t.untilTry();
    }
  });

  it("gives a request open across a sleep one awake minute, then tries again", async () => {
    const t = await world(client);
    t.api.answer(t.begins);
    void t.agent.converse("which tasks are open?");
    await t.asked(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    t.sleep(8 * 60 * MIN);
    await t.pass(MIN / 2);
    expect(t.turns).toHaveLength(0);
    await t.pass(MIN);
    await t.settled(1);
    expect(t.stuck()).toBe(false);
    const sent = t.api.requests.length;
    await t.cutAt(t.begins, 2);
    expect(t.api.requests.length).toBeGreaterThan(sent);
    expect(t.stuck()).toBe(false);
  });
});
