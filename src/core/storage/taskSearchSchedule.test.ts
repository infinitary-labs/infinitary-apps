import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { scheduleTaskSearchIndex } from "./taskSearchIndex";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// The review of INF-16648 set limits on how long the main process's writes may
// wait while the index fills. On a copy of a real record, steps with no rest
// between them passed those limits in 6 of 10 fills and refills.
it("rests after each step as long as the step took, at most the idle wait, so the record's lock is free between steps", async () => {
  const db = freshDatabase();
  const tasks = new TaskService({ db });
  const index = tasks.searchIndex;
  if (!index) throw new Error("the record has no word index");
  seedTask(tasks, { id: "harbour", title: "Chart the harbour", status: "running" });
  index.empty();
  // An ordinary step, a long one, and one a busy computer held for 4 s.
  const lengths = [10, 300, 4_000, 10];
  const steps: { from: number; to: number }[] = [];
  const cancel = scheduleTaskSearchIndex(index, {
    idleMs: 1_000,
    reader: {
      available: true,
      // The fill never moves here, so the index always has more to do.
      indexStep: async () => {
        const from = performance.now();
        await new Promise((resolve) => setTimeout(resolve, lengths[steps.length] ?? 10));
        steps.push({ from, to: performance.now() });
        return true;
      },
    },
  });
  try {
    await vi.advanceTimersByTimeAsync(5_700);
    const rests = steps.slice(1).map((step, at) => step.from - (steps[at]?.to ?? 0));
    expect(rests.slice(0, 3)).toEqual([10, 300, 1_000]);
  } finally {
    cancel();
    db.close();
  }
});
