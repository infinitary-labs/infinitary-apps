import { writeAskStrip } from "../../../src/core/orchestrator/requestStrips";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import { submitFeedbackWords } from "../../../src/shared/vocabulary";
import type { ForgeWriteAsk } from "../../../src/shared/writeAsk";
import type { HomeRead } from "../browserFreshHome";

const CARD_ID = "card-feedback-report";
const TASK_ID = "task-feedback-report";

export const asked: HomeRead[] = [["inf:cards:thread", [CARD_ID]]];

type Words = { title: string; issueTitle: string; issueBody: string };

/**
 * A /feedback report's card as its crewmate leaves it: the write it asked to
 * send kept on its task, the host's strip showing that write at the end of the
 * body, and the host's Submit feedback button beside the author's Not now.
 */
export default function seed(userDataDir: string, { title, issueTitle, issueBody }: Words): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, {
      id: TASK_ID,
      title: "Report the publish preview's fixed height",
      status: "idle",
    });
    const ask: ForgeWriteAsk = {
      id: "ask-1",
      kind: "github",
      host: "github.com",
      place: "GitHub",
      via: "account",
      method: "POST",
      path: "/repos/infinitary-labs/infinitary-apps/issues",
      body: JSON.stringify({ title: issueTitle, body: issueBody }),
      feedback: { kind: "bug", title: issueTitle, login: "octo-reporter" },
      at: Date.now(),
    };
    tasks.delivery.keepWriteAsk(TASK_ID, ask);
    new CardStore(db).upsert({
      id: CARD_ID,
      taskId: TASK_ID,
      author: "crewmate",
      meta: "crewmate",
      priority: 30,
      title,
      body: `<p>I drafted this problem report from what you described; nothing goes out before your click.</p>${writeAskStrip(ask)}`,
      status: "ready",
      createdAt: Date.now(),
      actions: [
        {
          id: "send",
          label: submitFeedbackWords(),
          default: true,
          effect: { kind: "request_write", ask: ask.id },
        },
        { id: "not-now", label: "Not now", declines: true },
      ],
    });
  } finally {
    db.close();
  }
}
