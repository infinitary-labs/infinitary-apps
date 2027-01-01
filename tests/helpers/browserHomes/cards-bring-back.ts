import { join } from "node:path";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import { seedProject } from "../../e2e/projectSeed";
import type { HomeRead } from "../browserFreshHome";

type Project = { repoId: string; name: string; key: string };
type Aside = { task: string; title: string; repoId: string };
type Input = { projects: Project[]; waiting: string[]; aside: Aside[] };

const WAITING = 2;
const ASIDE = 3;

const idOf = (index: number) => `back-${index + 1}`;

/** Each card's thread, read when the stage shows or prepares it. */
export const asked: HomeRead[] = Array.from({ length: WAITING + ASIDE }, (_, i) => [
  "inf:cards:thread",
  [idOf(i)],
]);

/**
 * Notes of one urgency, each a minute after the one before: the waiting ones first, then those
 * put aside, each about a task of one of the projects.
 */
export default function seed(userDataDir: string, { projects, waiting, aside }: Input): void {
  if (waiting.length !== WAITING || aside.length !== ASIDE)
    throw new Error(`The seed holds ${WAITING} waiting notes and ${ASIDE} put aside`);
  const db = openDatabase(userDataDir);
  try {
    for (const { repoId, name, key } of projects)
      seedProject(db, {
        id: repoId,
        path: join(userDataDir, name),
        name,
        setupKind: "clone",
        origin: null,
        runsOn: null,
        delivery: "direct-pr",
        addedAt: Date.now(),
        key,
      });
    const tasks = new TaskService({ db, strict: true });
    const store = new CardStore(db);
    const note = (index: number, title: string) => ({
      id: idOf(index),
      priority: 25,
      title,
      body: `<p>${title}.</p>`,
      actions: [],
      status: "ready" as const,
      createdAt: Date.UTC(2026, 11, 28, 9, index),
    });
    for (const [index, title] of waiting.entries())
      store.upsert({ ...note(index, title), author: "firstmate", meta: "firstmate" });
    for (const [index, { task, title, repoId }] of aside.entries()) {
      const about = seedTask(tasks, { id: `task-${index}`, title: task, repoId, status: "idle" });
      const card = note(WAITING + index, title);
      store.upsert({
        ...card,
        author: "crewmate",
        meta: "crewmate",
        taskId: about.id,
        minimized: true,
      });
    }
  } finally {
    db.close();
  }
}
