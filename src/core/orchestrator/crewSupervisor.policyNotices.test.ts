/**
 * A start recovers a policy edit whose notice a quit kept from the lane, and
 * queues nothing for one already told (#2559): copies queued at every start
 * filled the rows one delivery reads, and an idle task heard nothing again.
 */

import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { INBOX_PENDING_LIMIT } from "../storage/inboxStore";

fakeCrewTimersEachTest();

describe("policy notices at start", () => {
  async function editedIdleTask() {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Careful change",
      intent: intentOf("Build the change"),
    });
    await tick();
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    h.tasks.updateFields(taskId, { policies: { rigor: "reviewed" } }, "captain");
    /** The start's recovery, as a fresh process runs it. */
    const start = async () => {
      const hooks = Reflect.get(h.supervisor, "hooks");
      Reflect.set(h.supervisor, "recoveredPendingSettles", false);
      h.supervisor.setFirstmateHooks(hooks);
      await Promise.resolve();
    };
    const notices = () =>
      h.inbox.allFor(taskId).filter((row) => row.facts?.kind === "task-policies-changed");
    return { ...h, taskId, start, notices };
  }

  it("recovers a notice a quit kept from the lane, once however often the app starts", async () => {
    const { start, notices } = await editedIdleTask();
    expect(notices()).toHaveLength(0);
    for (let n = 0; n < 5; n++) await start();
    expect(notices()).toHaveLength(1);
  });

  it("does not tell a crewmate again what it already read", async () => {
    const { supervisor, inbox, taskId, start, notices } = await editedIdleTask();
    supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    inbox.ack(notices().map((row) => row.id));
    await start();
    expect(notices()).toHaveLength(0);
  });

  it("still tells a later edit", async () => {
    const { supervisor, tasks, taskId, start, notices } = await editedIdleTask();
    supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    tasks.updateFields(taskId, { policies: { rigor: "quick" } }, "captain");
    await start();
    expect(notices()).toHaveLength(2);
  });

  it("clears the copies earlier versions left, so a message behind them is delivered", async () => {
    const { supervisor, inbox, taskId, start, notices } = await editedIdleTask();
    for (let n = 0; n <= INBOX_PENDING_LIMIT; n++)
      supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    const newest = notices().at(-1)?.id;
    const message = inbox.enqueue(taskId, "Use the new icons");
    const delivered = () =>
      supervisor.facts.deliverableRows(taskId, Date.now()).map((row) => row.id);
    expect(delivered()).toEqual([]);
    await start();
    expect(notices().map((row) => row.id)).toEqual([newest]);
    expect(delivered()).toContain(message);
  });

  it("keeps the copies that hold a lane after crashes, so nothing behind them starts a turn", async () => {
    const { supervisor, inbox, taskId, start, notices } = await editedIdleTask();
    supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    inbox.holdStuck(taskId, 2);
    const held = notices().map((row) => row.id);
    for (let n = 0; n < 3; n++) supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    const newest = notices().at(-1)?.id;
    inbox.enqueue(taskId, "Use the new icons");
    await start();
    expect(notices().map((row) => row.id)).toEqual([...held, newest]);
    expect(inbox.stuck(taskId)?.crashes).toBe(2);
    expect(supervisor.facts.deliverableRows(taskId, Date.now())).toEqual([]);
  });

  it("keeps the copy that counts a provider's refusals after the task moved to another", async () => {
    const { supervisor, inbox, taskId, start, notices } = await editedIdleTask();
    supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    const [counted] = notices();
    if (!counted) throw new Error("The edit queued no notice");
    for (let n = 0; n < 2; n++) {
      inbox.markDelivered([counted.id]);
      inbox.releaseAfterProviderFailure([counted.id], { refusal: "refused" });
    }
    inbox.movedProvider(taskId);
    expect(inbox.get(counted.id)?.refusals).toBe(2);
    supervisor.policiesChanged(taskId, { rigor: "reviewed" });
    await start();
    expect(inbox.get(counted.id)?.refusals).toBe(2);
  });
});
