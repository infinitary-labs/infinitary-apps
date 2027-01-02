import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { seedProject } from "../../src/core/workspace/seedProject";
import { FakeForge, insertTask, setup } from "./prCiHarness";
import { seedDelivery } from "./taskDelivery";

/**
 * A task on a GitHub project holding a review of a merge request in a second project on
 * gitlab.com; each project's forge answers with its own display name and a train that is on.
 * Both project rows are seeded, so no repository is made.
 */
export function reviewOnAnotherHost() {
  const github = new FakeForge({ kind: "github", place: "GitHub" });
  const gitlab = new FakeForge({ kind: "gitlab", place: "GitLab" });
  Object.assign(github, { mergesOnTrain: async () => true });
  Object.assign(gitlab, { mergesOnTrain: async () => true });
  const at = setup({
    forge: github,
    forgeFor: (repo) => (repo?.origin?.includes("gitlab.com") ? gitlab : github),
  });
  for (const [id, origin] of [
    ["repo-github", "https://github.com/x/y.git"],
    ["repo-gitlab", "https://gitlab.com/g/h.git"],
  ] as const) {
    const path = join(at.paths, id);
    mkdirSync(path);
    seedProject(at.db, { id, name: id, path, origin, delivery: "direct-pr" });
  }
  insertTask(at.tasks, { repoId: "repo-github", repoDir: at.paths });
  seedDelivery(at.tasks, "ab12cd34", {
    mergeReviews: [
      {
        id: "mr-2",
        kind: "gitlab",
        host: "gitlab.com",
        owner: "g",
        name: "h",
        repoId: "repo-gitlab",
        number: 9,
        headSha: "4f2a9c1d7e3b8a6f5c0d2e9b1a7c4f3e8d6b2a10",
        base: "main",
        branch: "release",
        method: "squash",
        title: "chore: release",
        at: 1,
      },
    ],
  });
  return { at, reviewId: "mr-2" };
}
