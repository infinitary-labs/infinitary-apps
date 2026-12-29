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

describe("comments on a GitLab merge request", () => {
  it("wakes on a note the merge request's unchanged time hides, names its discussion, and never wakes on the crewmate's own reply", async () => {
    const h = setup();
    h.discussions.push({
      id: "9f3a",
      notes: [
        {
          id: 501,
          body: "This drops the caption.",
          author: { id: WRITER, username: "maintainer" },
          position: { new_path: "src/invite.ts", new_line: 42 },
        },
      ],
    });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite")).toHaveLength(1);
    expect(h.wakes("invite")[0]?.comments).toEqual([
      {
        id: 501,
        kind: "line",
        author: "maintainer",
        relation: "can-write",
        path: "src/invite.ts",
        line: 42,
        discussion: "9f3a",
      },
    ]);
    // The crewmate replies in the thread; the gateway keeps the note's id; the merge request's time has not moved.
    h.discussions[0]?.notes.push({
      id: 502,
      body: "Fixed.",
      author: { id: ME, username: "me" },
      position: { new_path: "src/invite.ts", new_line: 42 },
    });
    seedDelivery(h.tasks, "invite", { sentComments: [502] });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite")).toHaveLength(1);
    // A later note by the reviewer in the same thread still wakes, though the time stood still.
    h.discussions[0]?.notes.push({
      id: 503,
      body: "Thanks, one more.",
      author: { id: WRITER, username: "maintainer" },
      position: { new_path: "src/invite.ts", new_line: 42 },
    });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([[501], [503]]);
    expect(h.wakes("invite")[1]?.comments[0]).toMatchObject({ replyTo: 501, discussion: "9f3a" });
  });

  it("reads a discussion page whose words pass the raw tool's 256 KiB limit, and a note after it still wakes", async () => {
    const h = setup();
    h.discussions.push(
      {
        id: "long",
        notes: [
          { id: 701, body: "x".repeat(400 * 1024), author: { id: WRITER, username: "maintainer" } },
        ],
      },
      {
        id: "next",
        notes: [{ id: 702, body: "after", author: { id: WRITER, username: "maintainer" } }],
      },
    );
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([[701, 702]]);
  });
});
