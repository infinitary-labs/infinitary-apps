/**
 * A start clears the copies of a policy notice that earlier versions queued at
 * every start (#2559): they fill the rows one delivery reads, and an idle task
 * hears nothing queued after them.
 */

import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { INBOX_PENDING_LIMIT, InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

const TASK = "gauge";

describe("repeated policy notices at start", () => {
  async function editedIdleTask() {
    const { db, paths, workspace, tasks, supervisor, inbox } = setup(fakeCrewmate());
    await tick(); // The first start's own recovery is over before the task exists.
    seedTask(tasks, {
      id: TASK,
      title: "Build the gauge",
      status: "idle",
      worktreeDir: "/work/gauge",
    });
    tasks.updateFields(TASK, { policies: { rigor: "reviewed" } }, "captain");
    /** The edit's notice, and each copy an earlier version's start queued the same way. */
    const queueNotice = () => supervisor.policiesChanged(TASK, { rigor: "reviewed" });
    const notices = () =>
      inbox.allFor(TASK).filter((row) => row.facts?.kind === "task-policies-changed");
    /** The next launch over the same saved data; answers what its delivery would carry. */
    const start = async () => {
      supervisor.disposeAll();
      const next = reboot(
        { db, paths, workspace },
        vi.fn(async () => fakeCrewmate()),
      );
      next.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
      await tick();
      return next.facts.deliverableRows(TASK, Date.now()).map((row) => row.id);
    };
    return { supervisor, inbox, queueNotice, notices, start };
  }

  it("leaves the newest copy, so a message behind them is delivered", async () => {
    const { supervisor, inbox, queueNotice, notices, start } = await editedIdleTask();
    for (let n = 0; n <= INBOX_PENDING_LIMIT; n++) queueNotice();
    const newest = notices().at(-1)?.id;
    const message = inbox.enqueue(TASK, "Use the new icons");
    expect(supervisor.facts.deliverableRows(TASK, Date.now())).toEqual([]);
    expect(await start()).toEqual([newest, message]);
    expect(notices().map((row) => row.id)).toEqual([newest]);
  });

  it("leaves one notice when a quit came between the notice and its saved name", async () => {
    const { queueNotice, notices, start } = await editedIdleTask();
    const saved = vi.spyOn(InboxStore.prototype, "recordOnce").mockImplementationOnce(() => {
      throw new Error("the app stopped here");
    });
    expect(queueNotice).toThrow("the app stopped here");
    saved.mockRestore();
    expect(notices()).toHaveLength(1);
    await start();
    expect(notices()).toHaveLength(1);
  });

  it("keeps the copies that hold a lane after crashes, so nothing behind them starts a turn", async () => {
    const { inbox, queueNotice, notices, start } = await editedIdleTask();
    queueNotice();
    inbox.holds.holdStuck(TASK, 2);
    const held = notices().map((row) => row.id);
    for (let n = 0; n < 3; n++) queueNotice();
    const newest = notices().at(-1)?.id;
    inbox.enqueue(TASK, "Use the new icons");
    expect(await start()).toEqual([]);
    expect(notices().map((row) => row.id)).toEqual([...held, newest]);
    expect(inbox.holds.stuck(TASK)?.crashes).toBe(2);
  });

  it("keeps the copy that counts a provider's refusals after the task moved to another", async () => {
    const { inbox, queueNotice, notices, start } = await editedIdleTask();
    queueNotice();
    const [counted] = notices();
    if (!counted) throw new Error("The edit queued no notice");
    for (let n = 0; n < 2; n++) {
      inbox.markDelivered([counted.id]);
      inbox.holds.releaseAfterProviderFailure([counted.id], { refusal: "refused" });
    }
    inbox.holds.movedProvider(TASK);
    expect(inbox.get(counted.id)?.refusals).toBe(2);
    queueNotice();
    await start();
    expect(inbox.get(counted.id)?.refusals).toBe(2);
  });
});
