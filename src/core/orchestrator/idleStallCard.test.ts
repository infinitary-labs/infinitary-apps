import type { Card } from "@shared/cards";
import type { MergeReview } from "@shared/mergeReview";
import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { raiseStallCard } from "./idleStallCard";

it("issue #407: a selected request does not borrow the saved page of the same number in another repository", () => {
  const db = freshDatabase();
  try {
    const tasks = new TaskService({ db });
    const { id } = seedTask(tasks, {
      id: "review-settings-fix",
      title: "Review the settings fix",
      status: "completed",
    });
    const selected = {
      id: "saving-extension-event-review",
      kind: "github",
      host: "github.com",
      owner: "microsoft",
      name: "vscode",
      number: 373,
      headSha: "27d401ce5199575d3110448b3ea1f8a9def04703",
      base: "master",
      branch: "feature/saving_extension_event",
      method: "squash",
      title: "Expose FILE_SAVING event to extensions",
      at: Date.now(),
    } satisfies MergeReview;
    seedDelivery(tasks, id, {
      mode: "direct-pr",
      prNumber: selected.number,
      prUrl: "https://github.com/infinitary-labs/infinitary-apps/pull/373",
      checkTarget: selected,
    });
    const task = tasks.get(id);
    if (!task) throw new Error("The saved task is missing");
    const raised: Card[] = [];
    raiseStallCard(
      {
        tasks,
        recordSort: (_id, _title, _wake, _verdict, _reason, _rule, effect) => effect(),
        raiseCard: (card) => raised.push(card),
      },
      task,
      true,
      selected.at,
    );
    expect(raised[0]?.body).toContain(`<span class="inf-mono">#${selected.number}</span>`);
    expect(raised[0]?.body).not.toMatch(/<a\b/);
  } finally {
    db.close();
  }
});
