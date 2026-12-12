import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PULL_REQUEST_COMMENTS_WAKE } from "@shared/pullComments";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../../../tests/helpers/taskDelivery";
import { createChangeDelivery } from "../../../orchestrator/changeDelivery";
import type { TypedWake } from "../../../orchestrator/wakes";
import { openInMemoryDatabase } from "../../../storage/db";
import { InboxStore } from "../../../storage/inboxStore";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { RepoRegistry } from "../../../workspace/repoRegistry";
import { seedProject } from "../../../workspace/seedProject";
import { GitLabForge } from "./gitlabForge";

// The task's intent (the captain's "i get the feeling that gh is fully
// integrated but that glab is not", filed as: wake the crewmate on new merge
// request comments, reply to and resolve a discussion): the wake path through
// the real GitLab forge, with GitLab's own answers for one merge request whose
// last-changed time stands still, and a batch's merge request routed by file.
const HOST = "gitlab.example.com";
const WRITER = 22;
const ME = 11;

type Note = {
  id: number;
  body: string;
  author: { id: number; username: string };
  position?: object;
};

function setup() {
  const db = openInMemoryDatabase();
  const tasks = new TaskService({ db, strict: true });
  const inbox = new InboxStore(db);
  const dir = scratchDir("inf-gitlab-comments-");
  seedProject(db, {
    id: "project",
    name: "App",
    path: dir,
    origin: `https://${HOST}/group/app.git`,
    delivery: "direct-pr",
  });
  const repos = new RepoRegistry(db, scratchDir("inf-gitlab-comments-fleet-"));
  for (const id of ["invite", "docs"]) {
    seedTask(tasks, {
      id,
      title: id,
      status: "idle",
      repoId: "project",
      repoDir: dir,
      worktreeDir: dir,
      branch: `inf/${id}`,
    });
    seedDelivery(tasks, id, {
      prNumber: 4,
      headSha: "a".repeat(40),
      ci: "green",
      ciAt: 0,
      servedWakes: [PULL_REQUEST_COMMENTS_WAKE],
    });
  }
  const discussions: { id: string; notes: Note[] }[] = [];
  const merge = { state: "opened", iid: 4, updated_at: "2026-12-01T10:00:00Z" };
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v4", "");
    if (path === "/user") return Response.json({ id: ME, username: "me" });
    if (path.endsWith("/merge_requests/4"))
      return Response.json({
        ...merge,
        web_url: `https://${HOST}/group/app/-/merge_requests/4`,
        sha: "a".repeat(40),
        source_branch: "inf/invite",
        target_branch: "main",
        detailed_merge_status: "mergeable",
        title: "t",
      });
    if (path.endsWith("/merge_requests/4/discussions")) return Response.json(discussions);
    if (path.includes("/members/all/")) return Response.json({ access_level: 40 });
    return Response.json({ message: "404" }, { status: 404 });
  });
  const forge = new GitLabForge(
    { kind: "gitlab", host: HOST, owner: "group", name: "app", dir },
    { token: async () => "key", apiBaseUrl: `https://${HOST}/api/v4`, fetch: fetcher },
  );
  const steer = (taskId: string, wake: TypedWake) => {
    if (wake.once !== undefined && !inbox.woken(taskId, wake.once))
      inbox.enqueueSteerOnce(taskId, { ...wake, once: wake.once });
  };
  const delivery = () =>
    createChangeDelivery({
      tasks,
      repos,
      forgeFor: () => forge,
      steer,
      commentsWatched: () => true,
    });
  const wakes = (taskId: string) =>
    inbox.allFor(taskId).flatMap((row) => (row.facts?.kind === "pull-comments" ? [row.facts] : []));
  return { tasks, dir, discussions, delivery, wakes, forge };
}

describe("comments on a GitLab batch merge request", () => {
  it("routes a batch's merge request note to the change whose commit touches its file, from the project's own copy, and leaves the app's continuation note", async () => {
    const h = setup();
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: h.dir, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    mkdirSync(join(h.dir, "src"), { recursive: true });
    writeFileSync(join(h.dir, "base.txt"), "base");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    writeFileSync(join(h.dir, "src/invite.ts"), "a");
    git("add", "-A");
    git("commit", "-q", "-m", "invite");
    const first = git("rev-parse", "HEAD");
    writeFileSync(join(h.dir, "docs.md"), "b");
    git("add", "-A");
    git("commit", "-q", "-m", "docs");
    const second = git("rev-parse", "HEAD");
    h.discussions.push(
      {
        id: "d1",
        notes: [
          {
            id: 601,
            body: "Line note",
            author: { id: WRITER, username: "maintainer" },
            position: { new_path: "src/invite.ts", new_line: 3 },
          },
        ],
      },
      {
        id: "d2",
        notes: [
          {
            id: 602,
            body: "<!-- infinitary-batch-stories -->\nMore",
            author: { id: ME, username: "me" },
          },
        ],
      },
    );
    const member = (taskId: string, commit: string) => ({
      taskId,
      branch: `inf/${taskId}`,
      head: commit,
      title: taskId,
      body: "",
      at: 1,
      commit,
    });
    const open = {
      branch: "infinitary-batch/ab12",
      head: second,
      base: "b0",
      number: 4,
      members: [member("invite", first), member("docs", second)],
      since: 1,
    };
    const pull = await h.forge.pull?.(4);
    await h.delivery().comments.readBatch({
      repo: { id: "project", path: h.dir } as never,
      open,
      pull: pull as never,
      forge: h.forge,
    });
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([[601]]);
    expect(h.wakes("docs")).toEqual([]);
  });
});
