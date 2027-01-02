/**
 * The quit and a closed task's copy still going: a cancelled or failed turn
 * closes its record and begins the copy's save and removal with nobody
 * waiting for it (`TaskClosing.closeRecord`). The quit waits for that
 * removal, within its bound, before the host closes the database under it.
 */
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import { QUIT_SETTLE_MS } from "./crewRuntime";

fakeCrewTimersEachTest();

/** A task whose cancelled turn closed it, and whose copy's removal holds until `gone` resolves. */
async function closedWithCopyGoing() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Cap the meter",
    intent: intentOf("cap the meter"),
  });
  await tick();
  const gone = deferred<void>();
  let removing = false;
  vi.spyOn(h.workspace, "retireTaskWorktree").mockImplementation(async () => {
    removing = true;
    await gone.promise;
    return { outcome: "removed" as const, kept: null };
  });
  await h.supervisor.sessions.interruptCrewmate(taskId, "cancel");
  crewmate.failPrompt("aborted");
  for (let round = 0; round < 20 && !removing; round += 1) await tick();
  expect(removing).toBe(true);
  return { ...h, taskId, gone };
}

function quit(h: Awaited<ReturnType<typeof closedWithCopyGoing>>) {
  const state = { quit: false };
  const quitting = h.supervisor.disposeAll().then(() => {
    state.quit = true;
  });
  return { state, quitting };
}

describe("the quit and a closed task's copy", () => {
  it("waits for a copy still being removed, so its record says it went", async () => {
    const h = await closedWithCopyGoing();
    const { state, quitting } = quit(h);
    await tick();
    expect(state.quit).toBe(false);
    expect(h.tasks.get(h.taskId)).toMatchObject({ workspaceState: "present" });
    h.gone.resolve();
    await quitting;
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "dropped", workspaceState: "removed" });
  });

  it("never holds the quit past its bound for a removal that does not end", async () => {
    const h = await closedWithCopyGoing();
    const { state, quitting } = quit(h);
    await vi.advanceTimersByTimeAsync(QUIT_SETTLE_MS - 1);
    expect(state.quit).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await quitting;
    expect(state.quit).toBe(true);
    expect(h.tasks.get(h.taskId)).toMatchObject({ workspaceState: "present" });
    h.gone.resolve();
  });
});
