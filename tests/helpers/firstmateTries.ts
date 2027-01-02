import { vi } from "vitest";
import { FIRSTMATE_FAILURE_CARD_ID } from "../../src/core/orchestrator/hostCards";
import { TICK_PERIOD_MS } from "../../src/core/orchestrator/ticker";
import type { CutFacts, SessionSpec } from "../../src/core/session/session";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../../src/core/storage/inboxStore";
import {
  type FakeSession,
  fakeSession,
  type HarnessDatabase,
  setup,
  tick,
} from "./firstmateHarness";

export const REQUEST_LIMIT = "Request timed out after 300 seconds";
export const NO_CONNECTION = "Connection error.";

/** How a turn's limit cut it, as the bounds' watcher says so (`CutFacts`). */
export const CUT = {
  unfinished: { began: true, slept: false, reached: true },
  silent: { began: false, slept: false, reached: true },
  slept: { began: true, slept: true, reached: true },
  unreached: { began: true, slept: false, reached: false },
} satisfies Record<string, CutFacts>;

/**
 * A first mate whose turns the test ends, on a computer the test puts to
 * sleep and whose connection it cuts. A caller calls `fakeClockEachTest()`;
 * with `db` it is that app, restarted.
 */
export function triesInstall(
  options: Parameters<typeof setup>[0] & { db?: HarnessDatabase; offline?: boolean } = {},
) {
  const computer = { sleptMs: 0, offline: options.offline ?? false, checks: 0 };
  const sessions: FakeSession[] = [];
  let spec: SessionSpec | undefined;
  const f = setup({
    sleptMs: () => computer.sleptMs,
    providerReaches: async () => {
      computer.checks += 1;
      return !computer.offline;
    },
    piSeat: async (opened) => {
      spec = opened;
      const session = fakeSession(opened.model);
      sessions.push(session);
      return session;
    },
    ...options,
  });
  const last = () => {
    const session = sessions.at(-1);
    if (!session) throw new Error("The first mate has opened no session");
    return session;
  };
  const fail = async (words: string) => {
    last().emitTurnFailed(words);
    last().resolveNextPrompt();
    await tick();
  };
  /** Time passes awake, one tick of the host's clock at a time. */
  const awake = async (ms: number) => {
    for (let left = ms; left > 0; left -= TICK_PERIOD_MS / 2) {
      vi.setSystemTime(Date.now() + Math.min(left, TICK_PERIOD_MS / 2));
      f.agent.pokeInbox(true);
      await tick();
    }
  };
  return {
    ...f,
    computer,
    last,
    fail,
    awake,
    cut: async (how: keyof typeof CUT, words = REQUEST_LIMIT) => {
      spec?.bounds?.watched?.onCut?.(CUT[how]);
      await fail(words);
    },
    answer: async (words = "Done.") => {
      last().emitTurnEnd(words);
      last().resolveNextPrompt();
      await tick();
    },
    say: async (words: string) => {
      await f.agent.converse(words);
      await tick();
    },
    wake: async (prompt: string) => {
      f.agent.notifyOp({ facts: { kind: "scheduled", prompt, catchUp: false } }, "scheduled");
      await tick();
    },
    /** The computer sleeps, and its first tick after the wake pokes the lane. */
    sleep: async (ms: number) => {
      computer.sleptMs += ms;
      vi.setSystemTime(Date.now() + ms);
      f.agent.pokeInbox(true);
      await tick();
    },
    /** Every prompt sent to the model, over every session. */
    prompts: () => sessions.flatMap((session) => session.prompts),
    stuck: () => new InboxStore(f.db).holds.stuck(FIRSTMATE_RECIPIENT) !== undefined,
    card: () => f.cards().find((card) => card.id === FIRSTMATE_FAILURE_CARD_ID),
    retry: async () => {
      f.supervisor.cardActions.act(FIRSTMATE_FAILURE_CARD_ID, "retry-firstmate");
      await tick();
    },
  };
}
