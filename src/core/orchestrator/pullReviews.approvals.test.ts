import { describe, expect, it } from "vitest";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgePull } from "../forge";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { observePullReview } from "./pullReviews";

const head = "96c639ed2070d9488d68382db34e63b58afc18e7";
const earlier = "6808758448a4e4342ae267bf86c25cc354e4fb0a";
const number = 42;

describe("GitHub approvals on the merge card (#3334)", () => {
  it("refreshes approval commits without changing the pull request head or merge status", () => {
    const db = openInMemoryDatabase();
    try {
      const tasks = new TaskService({ db, strict: true });
      const taskId = "meter";
      seedTask(tasks, { id: taskId, title: "Fix the meter refresh", status: "idle" });
      seedDelivery(tasks, taskId, { prNumber: number, headSha: head });
      const clean: ForgePull = {
        number,
        url: "https://github.com/octo/meterlab/pull/42",
        state: "open",
        merged: false,
        headSha: head,
        base: "main",
        readiness: "clean",
      };
      const delivery = () => tasks.get(taskId)?.delivery;
      observePullReview(
        tasks,
        taskId,
        { ...clean, review: { state: "none", approvalCommits: [earlier] } },
        1,
        false,
      );
      observePullReview(tasks, taskId, clean, 2, false);
      expect(delivery()?.pullReview?.approvalCommits).toEqual([earlier]);
      observePullReview(
        tasks,
        taskId,
        { ...clean, review: { state: "none", approvalCommits: [head] } },
        3,
        false,
      );
      expect(delivery()?.pullReview?.approvalCommits).toEqual([head]);
    } finally {
      db.close();
    }
  });
});
