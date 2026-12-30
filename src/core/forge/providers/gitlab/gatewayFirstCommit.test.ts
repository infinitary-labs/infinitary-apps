import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { freshDatabase } from "../../../../../tests/helpers/database";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { GithubGatewayService } from "../../../orchestrator/githubGateway";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { RepoRegistry } from "../../../workspace/repoRegistry";
import { MERGE_WRITE_REFUSAL } from "../../apiWriteGuard";
import { GitLabForge } from "./gitlabForge";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture() {
  const sent: string[] = [];
  let committed = false;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== "GET") {
      sent.push(`${req.method} ${req.url}`);
      committed = true;
    }
    res.writeHead(req.method === "GET" ? 200 : 201, { "Content-Type": "application/json" });
    // GitLab names no default branch for a project with no repository yet, and
    // its documented `empty_repo` field says so to a signed-in reader.
    res.end(
      JSON.stringify({
        id: 42,
        path_with_namespace: "group/field-notes",
        empty_repo: !committed,
        ...(committed ? { default_branch: "main" } : {}),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v4`;
  const db = freshDatabase();
  cleanup.push(
    () => {
      db.close();
    },
    () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  );
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, { id: "task-1", title: "Start the notes", status: "idle" });
  const account = () =>
    new GitLabForge(
      { kind: "gitlab", host: "gitlab.com", dir: "" },
      { apiBaseUrl, token: async () => "glpat-fixture-owned-by-app" },
    );
  const service = new GithubGatewayService({
    tasks,
    repos: new RepoRegistry(db, join(scratchDir("fm-gitlab-first-commit-"), "fleet")),
    forgeFor: account,
    accountForge: account,
    readChecks: async () => "checks pending",
    now: () => 1234,
    sleep: async () => {},
  });
  const add = (project: string, file: string) =>
    service
      .write(
        "task-1",
        {
          method: "POST",
          path: `/projects/${project}/repository/files/${file}`,
          body: JSON.stringify({ branch: "main", commit_message: "docs: add", content: "# Notes" }),
        },
        { host: "gitlab.com" },
        true,
      )
      .then(String, String);
  return { add, sent };
}

// The same first commit as GitHub's (../github/gatewayFirstCommit.test.ts), on GitLab.
it.each([
  ["path", "group%2Ffield-notes"],
  ["number", "42"],
])(
  "adds the first file of a GitLab project with no commit, named by its %s, and no later one to its default branch",
  async (_, project) => {
    const f = await fixture();
    await f.add(project, "README.md");
    expect(await f.add(project, "PRD.md")).toContain(MERGE_WRITE_REFUSAL);
    expect(f.sent).toEqual([`POST /api/v4/projects/${project}/repository/files/README.md`]);
  },
);
