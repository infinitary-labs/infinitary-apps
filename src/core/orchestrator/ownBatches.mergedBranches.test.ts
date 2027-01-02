import { expect, it } from "vitest";
import { standInGit } from "../../../tests/helpers/batchHost";
import { EXPORT, home, PARSER, REPO } from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

// #2873: a merged branch stays while "its task is open", "an open task's change builds on it" or
// it is "a branch open work goes into", each read from the open tasks' own records.
it("keeps a merged change's branch by what the project's open tasks build on and go into", async () => {
  const kept: string[] = [];
  let versions: string[] = [];
  const at = home((forge) => ({
    ...standInGit(forge),
    landedBranches: async ({ entries, kept: keeps, openVersions }) => {
      kept.push(...entries.filter(keeps).map(({ branch }) => branch));
      versions = openVersions().flatMap(({ head }) => head ?? []);
      return { removed: [], dropped: [], refused: [] };
    },
  }));
  const head = PARSER.head;
  const entry = (taskId: string, branch = `fm/${taskId}`) => ({
    taskId,
    branch,
    head,
    origin: "https://github.com/acme/meter.git",
    batch: 14,
    at: 1,
  });
  const closed = (id: string, repoId = REPO) => {
    insertTask(at.tasks, { id, repoId, branch: `fm/${id}` });
    at.tasks.close(id, { status: "done", reason: "merged", actor: "captain" });
  };
  for (const id of ["lone0001", "base0001", "elsewhr1"]) closed(id);
  at.addProject({ id: "repo-other", name: "other", path: "/other" });
  insertTask(at.tasks, { id: "open0001", repoId: REPO, branch: "fm/open0001" });
  seedDelivery(at.tasks, "open0001", { headSha: EXPORT.head });
  insertTask(at.tasks, {
    id: "part0001",
    repoId: REPO,
    branch: "fm/part0001",
    shape: { kind: "implement", built_on: { task: "base0001", branch: "fm/base0001", head } },
  });
  insertTask(at.tasks, {
    id: "into0001",
    repoId: REPO,
    branch: "fm/into0001",
    shape: { kind: "implement", into: "epic/meter" },
  });
  // Filed, not started: a task has a branch of its own only once it starts.
  insertTask(at.tasks, {
    id: "wait0001",
    repoId: REPO,
    branch: undefined,
    shape: { kind: "implement", into: " fm/queued " },
  });
  insertTask(at.tasks, {
    id: "othr0001",
    repoId: "repo-other",
    branch: "fm/othr0001",
    shape: { kind: "implement", into: "fm/elsewhr1" },
  });
  at.repos.recordBatch(REPO, {
    ...at.record(),
    landedBranches: [
      entry("lone0001"),
      entry("open0001"),
      entry("base0001"),
      entry("gone0001", "epic/meter"),
      entry("gone0002", "fm/queued"),
      entry("elsewhr1"),
    ],
  });
  await at.pass();
  await at.batches().fitted(REPO);
  expect(kept).toEqual(["fm/open0001", "fm/base0001", "epic/meter", "fm/queued"]);
  expect(versions).toContain(EXPORT.head);
});
