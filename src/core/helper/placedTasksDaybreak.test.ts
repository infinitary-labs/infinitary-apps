/**
 * The accepted Daybreak specification needs saved request and recovery facts
 * before admission. A queued write, including one whose wait ended in an I/O
 * failure, is not evidence that the requested marker reached the file.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import type { DaybreakHold } from "@shared/daybreak";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { steppedOutbox } from "../../../tests/helpers/steppedOutbox";
import { type PlacedTaskState, PlacedTasks } from "./placedTasks";

const TASK = "task-daybreak";
const oldHold: DaybreakHold = {
  failure: {
    requestId: "7b67db20-c47b-48f1-b50e-3e895aec7ccf",
    accountId: "acct-codex",
    model: { provider: "openai-codex", id: "gpt-6.1-sol" },
    requested: true,
    sent: true,
    reported: "standard",
    phase: "unconfirmed",
    failure: "unconfirmed",
  },
  sessionId: "saved-conversation",
  heldAt: 1797009855247,
};
const oldState: PlacedTaskState = {
  turn: 1,
  seq: 2,
  kept: 2,
  closed: false,
  daybreakHold: oldHold,
};
const nextState: PlacedTaskState = {
  ...oldState,
  daybreakHold: {
    ...oldHold,
    failure: { ...oldHold.failure, requestId: "ef7a61e8-25a3-4d57-a447-ad7d40f8d7e4" },
  },
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

function fixture() {
  let blocked = false;
  const io: typeof fs = {
    ...fs,
    renameSync: (from, to) => {
      if (blocked && String(to).endsWith("state.json"))
        throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
      fs.renameSync(from, to);
    },
  };
  const writer = steppedOutbox(io);
  const tasks = new PlacedTasks(
    scratchDir("infinitary-daybreak-written-state-"),
    undefined,
    writer.factory,
  );
  cleanups.push(async () => {
    blocked = false;
    await tasks.closeOutboxes();
  });
  const file = join(tasks.ensure(TASK).root, "state.json");
  return {
    writer,
    tasks,
    file,
    block: () => {
      blocked = true;
    },
  };
}

describe("the worker's saved Daybreak marker", () => {
  it("waits for the writer before reading the saved marker", async () => {
    const h = fixture();
    h.tasks.writeState(TASK, oldState);
    h.tasks.saveState(TASK, nextState);
    let resolved = false;
    const reading = h.tasks.readWrittenState(TASK).then((state) => {
      resolved = true;
      return state;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(h.writer.write()).toBe(true);
    h.writer.hearAll();
    await expect(reading).resolves.toEqual(nextState);
  });

  it.each(["old", "missing", "invalid"] as const)(
    "does not report queued state as saved after a failed write over an %s file",
    async (kind) => {
      const h = fixture();
      if (kind === "old") h.tasks.writeState(TASK, oldState);
      if (kind === "invalid") fs.writeFileSync(h.file, '{"turn":1,"daybreakHold":');
      const before = fs.existsSync(h.file) ? fs.readFileSync(h.file, "utf8") : undefined;
      h.block();
      h.tasks.saveState(TASK, nextState);
      const reading = h.tasks.readWrittenState(TASK);
      const observed =
        kind === "old"
          ? expect(reading).resolves.toEqual(oldState)
          : kind === "missing"
            ? expect(reading).rejects.toMatchObject({ code: "ENOENT" })
            : expect(reading).rejects.toBeInstanceOf(SyntaxError);
      expect(h.writer.write()).toBe(true);
      h.writer.hearAll();
      await observed;
      expect(h.tasks.state(TASK)).toEqual(nextState);
      expect(fs.existsSync(h.file) ? fs.readFileSync(h.file, "utf8") : undefined).toBe(before);
    },
  );
});
