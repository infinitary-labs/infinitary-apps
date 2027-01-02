import type { MergeReview } from "@shared/mergeReview";
import { expect, test } from "vitest";
import { freshDatabase } from "../../tests/helpers/database";
import { seedDelivery } from "../../tests/helpers/taskDelivery";
import { taskPushBranchesOf } from "./homeProjectGit";
import { seedTask } from "./tasks/seedTask";
import { TaskService } from "./tasks/taskService";
import { RepoRegistry } from "./workspace/repoRegistry";
import { seedProject } from "./workspace/seedProject";

// Review of PR #2403: assigned, opened, and editable review branches are limited to their recorded repositories.
test("matches task ownership across two record forms, six destinations, and two path spellings", async () => {
  expect.assertions(24);
  const db = freshDatabase();
  try {
    const repos = new RepoRegistry(db, "/fleet");
    const project = seedProject(db, {
      id: "reader",
      name: "Reader",
      path: "/fleet/reader",
      origin: "https://github.com/editorial/reader.git",
    });
    const tasks = new TaskService({ db, repos });
    const task = seedTask(tasks, {
      id: "reader-october",
      title: "Update document reading",
      repoId: project.id,
      status: "running",
      branch: "inf/update-reading",
    });
    const published = {
      kind: "github",
      host: "github.com",
      owner: "editorial",
      name: "reader",
      branch: "reading-queue",
      number: 42,
      headRepo: "editorial/reader",
    } as const;
    const legacy: MergeReview = {
      ...published,
      id: "mr41",
      branch: "legacy-reading",
      number: 41,
      headRepo: "contributor/reader",
      opened: true,
      base: "main",
      headSha: "78dfc887bd6e38412b1bb57808cb88d104d0937a",
      method: "squash",
      title: "Restore reading history",
      at: 1,
    };
    seedDelivery(tasks, task.id, {
      publicationOrigin: project.origin ?? undefined,
      publicationPushOrigin: "https://github.com/contributor/reader.git",
      mergeReviews: [
        { ...legacy, ...published, id: "mr42" },
        legacy,
        { ...legacy, id: "mr41-older", headRepo: "retired-contributor/reader" },
        { ...legacy, id: "mr39", number: 39, branch: "unknown-source", headRepo: undefined },
        { ...legacy, id: "mr46", number: 46, branch: "read-only", opened: undefined },
        {
          ...legacy,
          id: "mr47",
          number: 47,
          branch: "allowed-edit",
          opened: undefined,
          maintainerEditsAllowed: true,
        },
        {
          ...legacy,
          id: "mr48",
          number: 48,
          branch: "denied-edit",
          opened: undefined,
          maintainerEditsAllowed: false,
        },
      ],
    });
    const explicit = {
      ...published,
      number: 44,
      branch: "document-analysis",
      headRepo: "maintainer/reader",
    };
    const read = taskPushBranchesOf(tasks, repos);
    const destinations = [
      {
        host: "github.com",
        repository: "editorial/reader",
        legacy: ["reading-queue"],
        recorded: ["reading-queue"],
      },
      {
        host: "github.com",
        repository: "Contributor/Reader",
        legacy: ["inf/update-reading", "legacy-reading", "allowed-edit"],
        recorded: ["inf/update-reading", "legacy-reading", "allowed-edit"],
      },
      {
        host: "github.com",
        repository: "maintainer/reader",
        legacy: [],
        recorded: ["document-analysis"],
      },
      { host: "github.com", repository: "contributor/reader-archive", legacy: [], recorded: [] },
      { host: "github.com", repository: "retired-contributor/reader", legacy: [], recorded: [] },
      { host: "github.example.test", repository: "contributor/reader", legacy: [], recorded: [] },
    ];
    for (const form of ["legacy", "recorded"] as const) {
      if (form === "recorded")
        seedDelivery(tasks, task.id, {
          openedPushHeads: [published, { ...legacy, headRepo: "contributor/reader" }, explicit],
        });
      for (const { host, repository, ...owners } of destinations)
        for (const suffix of ["", ".git"])
          expect(
            (await read(task.id, { host, repository: `${repository}${suffix}` })).owned,
          ).toEqual(owners[form]);
    }
  } finally {
    db.close();
  }
});
