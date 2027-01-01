import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginAnthropicStream,
  type Reply,
  type StubApi,
  startStubApi,
  writeAnthropicTextStart,
} from "../../../tests/helpers/anthropicDialect";
import { claudeSeatBox, seatBoxesFlushed } from "../../../tests/helpers/claudeSeatHarness";
import { setup } from "../../../tests/helpers/firstmateHarness";
import { piStubRuntime } from "../../../tests/helpers/piStubRuntime";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { resetStoreLeasesForTest } from "../claude/claudeStoreLease";
import { createPiSessionFactory } from "../pi/sessionFactory";
import { BoundsWatcher } from "../session/bounds";
import type { SessionFactory, SessionSpec } from "../session/session";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { FIRSTMATE_FAILURE_CARD_ID } from "./hostCards";
import { reachesModel } from "./providerReach";
import { TICK_PERIOD_MS } from "./ticker";

/**
 * Each row of when the first mate goes on by itself and when it stops
 * (docs/firstmate-runaway-hardening.md, point 5; docs/inbox.md, "The honest
 * retry"), on the real agent over both real clients - Pi in process, and the
 * SDK's own Claude client boxed by the seat's harness - against a local stub
 * API that answers, goes silent or is gone. Only the clock is the test's: the
 * bounds, the lane's wait and the computer's sleep read it, and no case waits
 * a limit out.
 */

vi.setConfig({ testTimeout: 30_000 });

const MIN = 60_000;
const silent: Reply = () => {};
/** The answer begins with its first words, and nothing comes after. */
const begins: Reply = (request, res) => {
  beginAnthropicStream(res, 42, request.n);
  writeAnthropicTextStart(res, 0, "Let me see");
};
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

type Client = { factory: SessionFactory; spec: (given: SessionSpec) => SessionSpec };

async function piClient(api: StubApi): Promise<Client> {
  const model = { provider: "fm-contract", id: "stub-1" };
  const runtime = await piStubRuntime(api.url, model);
  return {
    factory: createPiSessionFactory({
      agentDir: join(scratchDir("infinitary-tries-pi-"), "agent"),
      runBash: () => {
        throw new Error("The first mate runs no shell here");
      },
    }),
    spec: (given) => ({ ...given, binding: { backend: "pi", runtime }, model }),
  };
}

async function claudeClient(api: StubApi): Promise<Client> {
  const box = claudeSeatBox(api);
  return {
    factory: box.sessions,
    spec: (given) => ({
      ...given,
      cwd: box.cwd,
      binding: { backend: "claude", accountId: "acct_claude" },
      model: { provider: "anthropic-claude", id: "claude-opus-5-5" },
      shape: {
        turns: "rolling",
        record: { dir: join(box.home, "firstmate", "claude") },
      },
    }),
  };
}

async function world(client: (api: StubApi) => Promise<Client>) {
  const api = await startStubApi();
  const { factory, spec } = await client(api);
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
    providerReaches: async () => computer.network && (await reachesModel({ url: api.url })),
    piSeat: (given) => watched.open(spec(given)),
  });
  const holds = new InboxStore(f.db).holds;
  const failures = () => f.turns.filter((turn) => turn.failed).length;
  const tick = () => {
    for (const run of [...ticks]) run(Date.now());
    f.agent.pokeInbox();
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
  /** Time passes until the lane's wait ends and its try starts. */
  const untilTry = async () => {
    for (let waited = 0; !f.agent.isBusy(); waited += TICK_PERIOD_MS / 2) {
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
      await api.close();
    },
  });
  return {
    ...f,
    api,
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
    card: () => f.cards().find((card) => card.id === FIRSTMATE_FAILURE_CARD_ID),
  };
}

describe.each([
  ["Pi", piClient],
  ["Claude", claudeClient],
] as const)("a first mate through %s", (_name, client) => {
  it("stops after two answers begun and not finished", async () => {
    const t = await world(client);
    await t.cutAt(begins, 1);
    expect(t.stuck()).toBe(false);
    await t.cutAt(begins, 2);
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
    t.api.answer((request, res) => {
      beginAnthropicStream(res, 42, request.n);
      res.end();
    });
  });

  it("counts neither an outage between two unfinished answers, nor an answer cut with no internet", async () => {
    const t = await world(client);
    await t.cutAt(begins, 1);
    await t.cutAt(silent, 2);
    expect(t.stuck()).toBe(false);
    t.computer.network = false;
    await t.cutAt(begins, 3);
    expect(t.stuck()).toBe(false);
    t.computer.network = true;
    await t.cutAt(begins, 4);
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
    t.api.answer((request, res) => {
      beginAnthropicStream(res, 42, request.n);
      writeAnthropicTextStart(res, 0, "Two are open.");
      res.write(
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
      );
      res.end();
    });
    await t.untilTry();
    await vi.waitFor(() => expect(t.turns.at(-1)?.failed).toBe(false), { timeout: 20_000 });
    expect(t.failures()).toBe(1);
    expect(t.card()).toBeUndefined();
    expect(t.api.requests.at(-1)?.raw).toContain("which tasks are open?");
  });

  it("gives a request open across a sleep one awake minute, then tries again", async () => {
    const t = await world(client);
    t.api.answer(begins);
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
    await t.cutAt(begins, 2);
    expect(t.api.requests.length).toBeGreaterThan(sent);
    expect(t.stuck()).toBe(false);
  });
});
