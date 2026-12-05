import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

type Input = { titles: string[]; taskTitle: string; body: string };

/** The most cards the test stacks. */
const MOST = 3;

/** Each card's thread, read when it shows or is prepared. */
export const asked: HomeRead[] = Array.from({ length: MOST }, (_, i) => [
  "inf:cards:thread",
  [`packed-${i + 1}`],
]);

/**
 * Unseen notes from one crewmate's task, the first on top, so the card's
 * top row holds the pager, the new count, its task's title and its corner
 * buttons all at once. Every card's body is `body`.
 */
export default function seed(userDataDir: string, { titles, taskTitle, body }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, { id: "task-packed", title: taskTitle, status: "idle" });
    const cards = new CardStore(db);
    for (const [i, title] of titles.entries())
      cards.upsert({
        id: `packed-${i + 1}`,
        taskId: "task-packed",
        author: "crewmate",
        meta: taskTitle,
        priority: 50,
        title,
        body,
        status: "ready",
        createdAt: i + 1,
        model: "Mock model",
        actions: [],
      });
  } finally {
    db.close();
  }
}
