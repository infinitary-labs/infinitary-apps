import { describe, expect, it } from "vitest";
import { type Route, stub } from "../../../tests/helpers/githubForgeStub";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgePull } from "../forge";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { observePullReview, offeredStaleApprovals } from "./pullReviews";

const head = "96c639ed2070d9488d68382db34e63b58afc18e7";
const earlier = "6808758448a4e4342ae267bf86c25cc354e4fb0a";
const number = 42;
const taskId = "meter";
const clean: ForgePull = {
  number,
  url: "https://github.com/octo/meterlab/pull/42",
  state: "open",
  merged: false,
  headSha: head,
  base: "main",
  readiness: "clean",
};

describe("GitHub approvals on the merge card (#3334)", () => {
  it("refreshes approval commits without changing the pull request head or merge status", () => {
    const db = openInMemoryDatabase();
    try {
      const tasks = new TaskService({ db, strict: true });
      seedTask(tasks, { id: taskId, title: "Fix the meter refresh", status: "idle" });
      seedDelivery(tasks, taskId, { prNumber: number, headSha: head });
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

  // The review of #3455: an unanswered approval read must not erase or move confirmed evidence.
  const scopes = [
    { scope: "the same pull and head", next: {}, warns: true },
    {
      scope: "a new head",
      next: { headSha: "478d784bc87c25af57dc26b8208629ad5d332498" },
      warns: false,
    },
    { scope: "another pull at the same head", next: { number: 43 }, warns: false },
  ];
  it.each(scopes)(
    "keeps the warning only for the saved approval scope: $scope",
    async ({ next, warns }) => {
      const offered = { ...clean, ...next };
      const pullPath = `/repos/octo/meter/pulls/${offered.number}`;
      const answers = {
        "HTTP failure": { status: 502, json: { message: "Bad Gateway" } },
        "GraphQL errors": {
          json: { data: null, errors: [{ message: "API rate limit exceeded" }] },
        },
        "no approvals": {
          json: {
            data: {
              repository: {
                pullRequest: {
                  headRefOid: offered.headSha,
                  reviewDecision: null,
                  latestOpinionatedReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
                },
              },
            },
          },
        },
      } satisfies Record<string, ReturnType<Route>>;
      let read: ReturnType<Route>;
      const { forge } = await stub({
        [`GET ${pullPath}`]: () => ({
          json: {
            number: offered.number,
            html_url: `https://github.com/octo/meter/pull/${offered.number}`,
            state: "open",
            head: { sha: offered.headSha },
            base: { ref: "main" },
            mergeable: true,
            mergeable_state: "clean",
          },
        }),
        "POST /graphql": () => read,
      });
      for (const [reply, answer] of Object.entries(answers)) {
        read = answer;
        const db = openInMemoryDatabase();
        try {
          const tasks = new TaskService({ db, strict: true });
          seedTask(tasks, { id: taskId, title: "Fix the meter refresh", status: "idle" });
          seedDelivery(tasks, taskId, { prNumber: number, headSha: head });
          observePullReview(
            tasks,
            taskId,
            { ...clean, review: { state: "none", approvalCommits: [earlier] } },
            1,
            false,
          );
          expect(offeredStaleApprovals(tasks.get(taskId)?.delivery)).toBe(true);
          seedDelivery(tasks, taskId, { prNumber: offered.number, headSha: offered.headSha });
          const pull = await forge.pull(offered.number, { approvalCommits: true });
          observePullReview(tasks, taskId, pull, 2, false);
          expect(offeredStaleApprovals(tasks.get(taskId)?.delivery), reply).toBe(
            warns && reply !== "no approvals",
          );
        } finally {
          db.close();
        }
      }
    },
  );
});
