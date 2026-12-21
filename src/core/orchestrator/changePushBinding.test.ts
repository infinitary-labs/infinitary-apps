import type { MergeReview } from "@shared/mergeReview";
import { MERGE_REVIEW_CAP } from "@shared/mergeReview";
import { expect, test } from "vitest";
import { onGitHub, openPull } from "../../../tests/helpers/mergeReviewsHarness";
import { insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { taskPushBranchesOf } from "../homeProjectGit";

const ATTACHED_PULL = {
  number: 57,
  url: "https://github.com/x/y/pull/57",
  state: "open" as const,
  merged: false,
  readiness: "clean" as const,
  headSha: "beef0057",
  branch: "analysis-job-foundations",
  title: "Add analysis job foundations",
  base: "analysis-decisions",
};

// Explicit attachment of an already-open request must outlive the history of check readings.
test("explicitly attaching pre-existing requests records their source beyond the check history", async () => {
  const { tasks, repos, service, forge } = setup();
  const id = "ab12cd34";
  await insertDirectPrTask(tasks, repos);
  const task = tasks.get(id);
  if (!task?.repoId) throw new Error("The task has no project");
  repos.configure(task.repoId, { origin: "https://github.com/x/y.git" });
  const project = { host: "github.com", repository: "x/y.git" };
  const pull = ATTACHED_PULL;
  const { branch, title } = pull;
  forge.change = { ...pull, headPushRepo: "x/y" };
  Object.assign(forge, { pull: async () => ({ ...pull, headRepo: "x/y" }) });
  const canPush = taskPushBranchesOf(tasks, repos);
  expect(await service.checkTool.checkForCrew(id, { pull: pull.number })).toContain(
    "Merge review mr",
  );
  expect((await canPush(id, project)).owned).not.toContain(branch);

  const answer = await service.publication.open(id, { branch, base: pull.base, title });
  expect(answer).toContain("Its description is unchanged");
  expect((await canPush(id, project)).owned).toContain(branch);
  expect(
    forge.calls.some(
      (call) => call.startsWith("openChange") || call.startsWith("updateChangeBody"),
    ),
  ).toBe(false);

  const checked: MergeReview[] = Array.from({ length: MERGE_REVIEW_CAP }, (_, i) => ({
    id: `mr${i}`,
    kind: "github",
    host: project.host,
    owner: "x",
    name: "y",
    number: 100 + i,
    headSha: "beef0123",
    headRepo: "x/y",
    branch: `release/v1.${i}`,
    base: "main",
    method: "squash",
    title: `Prepare v1.${i}`,
    at: i,
  }));
  seedDelivery(tasks, id, { mergeReviews: checked, checkTarget: checked.at(-1) });
  expect((await canPush(id, project)).owned).toEqual([task.branch, branch]);
  expect((await canPush(id, { ...project, repository: "contributor/y.git" })).owned).toEqual([]);
});

// A check read must not turn a legacy attachment with an unknown source into push authority.
test("keeps a legacy attachment without a known source read-only until explicit attachment", async () => {
  const { tasks, repos, service, forge } = setup();
  const id = "ab12cd34";
  await insertDirectPrTask(tasks, repos);
  const task = tasks.get(id);
  if (!task?.repoId) throw new Error("The task has no project");
  repos.configure(task.repoId, { origin: "https://github.com/x/y.git" });
  const project = { host: "github.com", repository: "x/y.git" };
  const pull = ATTACHED_PULL;
  const { branch } = pull;
  seedDelivery(tasks, id, {
    mergeReviews: [
      {
        id: "mr57",
        kind: "github",
        host: project.host,
        owner: "x",
        name: "y",
        number: pull.number,
        headSha: pull.headSha,
        branch,
        base: pull.base,
        method: "squash",
        title: pull.title,
        opened: true,
        at: 1,
      },
    ],
  });
  forge.change = { ...pull, headPushRepo: "x/y" };
  Object.assign(forge, { pull: async () => ({ ...pull, headRepo: "x/y" }) });
  const canPush = taskPushBranchesOf(tasks, repos);
  expect(await service.checkTool.checkForCrew(id, { pull: pull.number })).toContain(
    "Merge review mr",
  );
  expect((await canPush(id, project)).owned).not.toContain(branch);
  await service.publication.open(id, { branch, base: pull.base, title: pull.title });
  expect((await canPush(id, project)).owned).toContain(branch);
});

// Outside review of PR #2403: a prepared review grants only the source fork's allowed branch.
test("author permission in a prepared review grants only the fork branch and can be withdrawn", async () => {
  const at = await onGitHub();
  const read = taskPushBranchesOf(at.tasks, at.repos);
  const branches = async (repository: string) =>
    (await read(at.task.id, { host: "github.com", repository })).owned;
  const branch = "correct-reader-date";
  at.host.pull = openPull({ branch, headRepo: "contributor/y", maintainerCanModify: true });
  await at.prepare();
  expect(await branches("contributor/y.git")).toEqual([branch]);
  expect(await branches("x/y.git")).not.toContain(branch);
  at.host.pull = openPull({ branch, headRepo: "contributor/y" });
  await at.prepare();
  expect(await branches("contributor/y.git")).toEqual([]);

  const other = await onGitHub();
  other.host.pull = openPull({ headRepo: "different-author/y" });
  await other.prepare();
  expect(
    await taskPushBranchesOf(other.tasks, other.repos)(other.task.id, {
      host: "github.com",
      repository: "different-author/y.git",
    }),
  ).toMatchObject({ owned: [] });
});
