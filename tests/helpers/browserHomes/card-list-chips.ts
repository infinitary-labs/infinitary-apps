import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

/** The card-list-chips test's story: two decisions on the stage and two put aside. */
type Input = { waiting: [string, string]; aside: [string, string] };

/** Each stacked card's thread, read when the stage under the list shows or prepares it. */
export const asked: HomeRead[] = [
  ["inf:cards:thread", ["chips-1"]],
  ["inf:cards:thread", ["chips-2"]],
];

export default function seed(userDataDir: string, { waiting, aside }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const cards = new CardStore(db);
    for (const [index, title] of [...waiting, ...aside].entries()) {
      const task = seedTask(tasks, { id: `chips-task-${index + 1}`, title, status: "idle" });
      cards.upsert({
        id: `chips-${index + 1}`,
        author: "crewmate",
        meta: "crewmate",
        taskId: task.id,
        priority: 20,
        title,
        body: `<p>${title}</p>`,
        actions: [
          { id: "yes", label: "Approve", default: true },
          { id: "no", label: "Not now" },
        ],
        status: "ready",
        createdAt: 10_000 + index,
        ...(index < waiting.length ? {} : { minimized: true }),
      });
    }
  } finally {
    db.close();
  }
}
