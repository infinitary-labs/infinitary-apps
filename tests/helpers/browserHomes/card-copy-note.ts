import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import { COPY_CARD_BODY, COPY_CARD_TITLE } from "../../fixtures/cardCopy";
import type { HomeRead } from "../browserFreshHome";

const CARD_ID = "card-copy-note";

export const asked: HomeRead[] = [["inf:cards:thread", [CARD_ID]]];

/** A crewmate's note holding an email to send, the journey's own (`tests/e2e/card-copy.spec.ts`). */
export default function seed(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    const task = seedTask(new TaskService({ db, strict: true }), {
      id: "copy-note",
      title: "Write to the customer whose order is late",
      status: "queued",
      startPolicy: "on-request",
    });
    new CardStore(db).upsert({
      id: CARD_ID,
      taskId: task.id,
      author: "crewmate",
      meta: "crewmate",
      priority: 15,
      title: COPY_CARD_TITLE,
      body: COPY_CARD_BODY,
      status: "ready",
      createdAt: Date.now(),
      actions: [],
    });
  } finally {
    db.close();
  }
}
