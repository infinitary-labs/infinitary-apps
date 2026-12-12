/**
 * Crew turns stop at a safe point on an account that must not serve them
 * any longer (docs/quota.md, "Keep going on credits"; docs/subscriptions-tab.md,
 * "Pausing an account"). Reported: with Keep going on credits off, a turn
 * already running when the account's included allowance ran out went on
 * billing extra usage the provider allowed, and pausing the account did not
 * stop it either. Each case drives a real CrewSupervisor through the crew
 * harness (tests/helpers/crewHarness.ts); the account's standing cut-off
 * and the account choice on a reopen are stand-ins.
 */
import type { CutOff } from "@shared/authFailure";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { AccountServeability } from "./idleAccountHolds";

fakeCrewTimersEachTest();

const SPENT = "acct_spent";
const MODEL = { provider: CLAUDE_PROVIDER_ID, id: "claude-opus" };
const OTHER = "acct_other";

/** A crewmate that stops at a safe point when asked, as a real session waits for its running call. */
function safelyStopping(): FakeCrewmate & { stops: (() => void)[] } {
  const crewmate = fakeCrewmate({ model: MODEL });
  const stops: (() => void)[] = [];
  crewmate.stopSafely = () =>
    new Promise((resolve) => {
      stops.push(() => {
        resolve("stopped");
        crewmate.finishPrompt();
      });
    });
  return Object.assign(crewmate, { stops });
}

function accountSetup() {
  const crewmate = safelyStopping();
  const reopened = fakeCrewmate({ model: MODEL });
  let standing: (CutOff & { since: number }) | undefined;
  const paused = new Set<string>();
  const serveability: AccountServeability = {
    cutOff: (accountId) => (accountId === SPENT ? standing : undefined),
    providerName: () => "Claude",
  };
  const reselect = vi.fn((_taskId: string, accountId: string | null) =>
    accountId && !paused.has(accountId)
      ? { accountId, changed: false }
      : { accountId: OTHER, changed: true },
  );
  const h = setup(crewmate, {
    accounts: {
      selectForSpawn: () => SPENT,
      reselectForResume: reselect,
      labelOf: (accountId) => accountId,
    },
    routedModel: MODEL,
    serveability,
    crewmates: [reopened],
  });
  const resumeRows = (taskId: string) =>
    h.inbox
      .allFor(taskId)
      .filter((row) => row.facts?.kind === "turn-resumed")
      .map((row) => row.facts);
  return {
    ...h,
    crewmate,
    reopened,
    reselect,
    resumeRows,
    /** The account's included allowance ran out until `resetsAt`, as the vault records it. */
    spend: (resetsAt: number) => {
      standing = { class: "no_headroom", since: Date.now(), resetsAt };
    },
    reset: () => {
      standing = undefined;
    },
    pause: (accountId: string) => {
      paused.add(accountId);
      h.supervisor.sessions.leaveAccount(accountId);
    },
  };
}

async function runningTask() {
  const h = accountSetup();
  const { taskId } = await h.supervisor.intake.commission({
    title: "Rewrite the importer",
    intent: intentOf("rewrite the importer"),
  });
  await tick();
  expect(h.crewmate.promptCalls).toHaveLength(1);
  return { ...h, taskId };
}

describe("a crew turn on an account that stops serving it", () => {
  it("stops at a safe point when a spent allowance holds its account, and goes on once it serves again", async () => {
    const h = await runningTask();
    h.spend(Date.now() + 60 * 60_000);
    h.supervisor.reconcileCutOffs();

    expect(h.crewmate.stops).toHaveLength(1);
    expect(h.resumeRows(h.taskId)).toEqual([{ kind: "turn-resumed", stopped: "account" }]);

    // The running call finishes; the hold keeps the next turn off the account.
    h.crewmate.stops[0]?.();
    await tick();
    expect(h.crewmate.promptCalls).toHaveLength(1);
    // A second reading of the same hold stops nothing more.
    h.supervisor.reconcileCutOffs();
    expect(h.crewmate.stops).toHaveLength(1);

    // The inbox's own sweep delivers the kept row once the account serves.
    h.reset();
    h.supervisor.reconcileCutOffs();
    await h.supervisor.watch.sweepInbox(Date.now());
    await tick();
    expect(h.crewmate.promptCalls).toHaveLength(2);
    expect(h.crewmate.promptCalls[1]).toContain(
      "Your last turn stopped at a safe point when the account it ran on stopped serving it",
    );
    await h.supervisor.disposeAll();
  });

  it("leaves a turn on an account that serves running", async () => {
    const h = await runningTask();
    h.supervisor.reconcileCutOffs();
    expect(h.crewmate.stops).toEqual([]);
    expect(h.resumeRows(h.taskId)).toEqual([]);
    await h.supervisor.disposeAll();
  });

  it("stops at a safe point when the captain pauses its account, and goes on on another account", async () => {
    const h = await runningTask();
    h.pause(SPENT);

    expect(h.crewmate.stops).toHaveLength(1);
    expect(h.resumeRows(h.taskId)).toEqual([{ kind: "turn-resumed", stopped: "account" }]);

    h.crewmate.stops[0]?.();
    await tick();
    // Its conversation on the paused account went, and its next turn opened
    // on an account that serves, with the words that say why it stopped.
    expect(h.crewmate.dispose).toHaveBeenCalled();
    expect(h.crewmate.promptCalls).toHaveLength(1);
    expect(h.reselect).toHaveBeenCalledWith(h.taskId, SPENT, expect.anything(), null);
    expect(h.reopened.promptCalls).toHaveLength(1);
    expect(h.reopened.promptCalls[0]).toContain(
      "Your last turn stopped at a safe point when the account it ran on stopped serving it",
    );
    await h.supervisor.disposeAll();
  });

  // Every turn boundary delivers through one path, so a paused turn whose
  // end a settle owns still lets its conversation go before its next words.
  it("lets the conversation go before its next words when a settle owned the paused turn's end", async () => {
    const h = await runningTask();
    h.pause(SPENT);
    // Stand-in: a settle waiting on this turn owns its idle boundary.
    vi.spyOn(h.supervisor.settling.locks, "turnEnded").mockReturnValueOnce(true);
    h.crewmate.stops[0]?.();
    await tick();
    expect(h.crewmate.promptCalls).toHaveLength(1);

    await h.supervisor.steer.steerCrewmate(h.taskId, "and the tests");
    await tick();
    expect(h.crewmate.dispose).toHaveBeenCalled();
    expect(h.crewmate.promptCalls).toHaveLength(1);
    expect(h.reopened.promptCalls).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  it("lets an idle crewmate's conversation go when the captain pauses its account", async () => {
    const h = await runningTask();
    h.crewmate.finishPrompt();
    await tick();
    h.pause(SPENT);
    await tick();

    expect(h.crewmate.stops).toEqual([]);
    expect(h.crewmate.dispose).toHaveBeenCalled();
    expect(h.resumeRows(h.taskId)).toEqual([]);

    // Its next words open it again on an account that serves.
    await h.supervisor.steer.steerCrewmate(h.taskId, "and the tests");
    await tick();
    expect(h.reselect).toHaveBeenCalledWith(h.taskId, SPENT, expect.anything(), null);
    expect(h.crewmate.promptCalls).toHaveLength(1);
    expect(h.reopened.promptCalls).toHaveLength(1);
    await h.supervisor.disposeAll();
  });
});
