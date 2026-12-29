import { GitLabForge } from "@core/forge/providers/gitlab/gitlabForge";
import { createChangeDelivery } from "@core/orchestrator/changeDelivery";
import { GithubGatewayService } from "@core/orchestrator/githubGateway";
import type { TypedWake } from "@core/orchestrator/wakes";
import { GITHUB_READ_TOOL, GITHUB_WRITE_TOOL } from "@core/pi/forgeTools";
import { bindTool } from "@core/session/tools";
import { openInMemoryDatabase } from "@core/storage/db";
import { InboxStore } from "@core/storage/inboxStore";
import { seedTask } from "@core/tasks/seedTask";
import { TaskService } from "@core/tasks/taskService";
import { RepoRegistry } from "@core/workspace/repoRegistry";
import { seedProject } from "@core/workspace/seedProject";
import { PULL_REQUEST_COMMENTS_WAKE } from "@shared/pullComments";
import { vi } from "vitest";
import { scratchDir } from "./scratchDirs";
import { seedDelivery } from "./taskDelivery";

/**
 * One GitLab stand-in for the comment wake's tests: a merge request whose
 * last-changed time never moves, its discussions, and the answers GitLab
 * gives a note read, a reply and a resolve. The real forge, watcher and
 * gateway run against it, and nothing here starts a process.
 */
export const HOST = "gitlab.example.com";
export const WRITER = 22;
export const ME = 11;

export type Note = {
  id: number;
  body: string;
  author: { id: number; username: string };
  position?: object;
  /** Another text of the note, to show a cut leaves it whole. */
  extra?: string;
};
export type Discussion = { id: string; notes: Note[]; resolved?: boolean };

export function setup(tasks_ = ["invite", "docs"]) {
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
  for (const id of tasks_) {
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
  const discussions: Discussion[] = [];
  /** Bytes of padding a resolve's answer carries, as GitLab answers one with the whole discussion. */
  const answers = { resolvePadding: 0 };
  let nextNote = 900;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v4", "");
    const method = init?.method ?? "GET";
    const mr = path.match(/\/merge_requests\/4(?:\/(.*))?$/);
    if (path === "/user") return json({ id: ME, username: "me" });
    if (path.includes("/members/all/")) return json({ access_level: 40 });
    if (!mr) return json({ message: "404" }, 404);
    const rest = mr[1] ?? "";
    if (rest === "" && method === "GET")
      return json({
        state: "opened",
        iid: 4,
        // GitLab moves this at most once a minute, so it never moves here.
        updated_at: "2026-12-01T10:00:00Z",
        web_url: `https://${HOST}/group/app/-/merge_requests/4`,
        sha: "a".repeat(40),
        source_branch: "inf/invite",
        target_branch: "main",
        detailed_merge_status: "mergeable",
        title: "t",
      });
    if (rest === "discussions" && method === "GET") {
      // GitLab pages by per_page and page, and names the next page in X-Next-Page.
      const size = Number(url.searchParams.get("per_page") ?? 20);
      const page = Number(url.searchParams.get("page") ?? 1);
      const answer = json(discussions.slice((page - 1) * size, page * size));
      if (page * size < discussions.length) answer.headers.set("x-next-page", String(page + 1));
      return answer;
    }
    const single = rest.match(/^notes\/(\d+)$/);
    if (single && method === "GET") {
      const note = discussions.flatMap((d) => d.notes).find((n) => n.id === Number(single[1]));
      return note ? json(note) : json({ message: "404" }, 404);
    }
    const reply = rest.match(/^discussions\/([^/]+)\/notes$/);
    if (reply && method === "POST") {
      const thread = discussions.find((d) => d.id === reply[1]);
      if (!thread) return json({ message: "404" }, 404);
      const note: Note = {
        id: nextNote++,
        body: JSON.parse(String(init?.body)).body,
        author: { id: ME, username: "me" },
        ...(thread.notes[0]?.position ? { position: thread.notes[0].position } : {}),
      };
      thread.notes.push(note);
      return json(note, 201);
    }
    const resolve = rest.match(/^discussions\/([^/]+)$/);
    if (resolve && method === "PUT") {
      const thread = discussions.find((d) => d.id === resolve[1]);
      if (!thread) return json({ message: "404" }, 404);
      thread.resolved = url.searchParams.get("resolved") === "true";
      return json({ ...thread, padding: "p".repeat(answers.resolvePadding) });
    }
    if (resolve && method === "GET") {
      const thread = discussions.find((d) => d.id === resolve[1]);
      return thread ? json(thread) : json({ message: "404" }, 404);
    }
    return json({ message: "404" }, 404);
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
  const gateway = new GithubGatewayService({
    tasks,
    repos,
    forgeFor: () => forge,
    readChecks: async () => "checks pending",
    now: () => 1234,
    sleep: async () => {},
  });
  const read = bindTool(GITHUB_READ_TOOL, { onGithubRead: (i) => gateway.read("invite", i) });
  const write = bindTool(GITHUB_WRITE_TOOL, { onGithubWrite: (i) => gateway.write("invite", i) });
  return { tasks, dir, discussions, answers, delivery, wakes, forge, gateway, read, write };
}
