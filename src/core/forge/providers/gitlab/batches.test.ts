import { describe, expect, it, vi } from "vitest";
import { passed, REPO, setup } from "../../../../../tests/helpers/batchesHarness";
import { BATCH_STORIES_MARKER } from "../../presentationText";
import { GitLabForge } from "./gitlabForge";

// Intent: the captain's approved plan for batches of their own, piece 1, on GitLab: a
// batch merges with "GitLab's merge without squash", a change is "a pushed branch ... and
// no pull request of its own" whose checks are read "by commit without a pull request",
// the batch branch is deleted after the merge, and a change that had its own merge
// request has it closed with a link.
//
// GitLab is the stand-in: its REST answers as its API documents them, through the
// forge's own `fetch`.

const HOST = "gitlab.example.com";
const API = `/api/v4/projects/${encodeURIComponent("acme/meter")}`;

type Call = { method: string; path: string; query: string; body: unknown };

function forgeAnswering(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return answer(call);
  });
  const forge = new GitLabForge(
    { kind: "gitlab", host: HOST, owner: "acme", name: "meter", dir: "/code/meter" },
    {
      token: async () => "glpat-disposable-test-key",
      apiBaseUrl: `https://${HOST}/api/v4`,
      fetch: fetcher,
      rebaseGapMs: 0,
    },
  );
  return { forge, calls };
}

const notFound = () => Response.json({ message: "404 Not Found" }, { status: 404 });

describe("the merges a GitLab project allows", () => {
  // The squash setting and merge method a project's own answer carries.
  it.each([
    ["default_off", "merge", { squash: true, rebase: false, merge: true }],
    ["default_on", "merge", { squash: true, rebase: false, merge: true }],
    ["always", "merge", { squash: true, rebase: false, merge: false }],
    ["never", "merge", { squash: false, rebase: false, merge: true }],
    ["default_off", "rebase_merge", { squash: true, rebase: true, merge: true }],
    ["default_off", "ff", { squash: true, rebase: true, merge: false }],
    ["never", "ff", { squash: false, rebase: true, merge: false }],
    ["always", "ff", { squash: true, rebase: false, merge: false }],
  ])(
    "reads squash setting %s with merge method %s as %j",
    async (squash_option, merge_method, ways) => {
      const { forge } = forgeAnswering(({ path }) =>
        path === API
          ? Response.json({ id: 7, path_with_namespace: "acme/meter", squash_option, merge_method })
          : notFound(),
      );
      expect(await forge.mergeWays()).toEqual(ways);
    },
  );
});

describe("merging a batch's merge request on GitLab", () => {
  const head = "c7e9d1f3b5a79d1c7e2a4b6f8091a3c5e7d9f1b3";
  const merged = "4d6f8a0c1e3a5c7e9b1d3f5a7c9e1b3d5f7a9c2b";
  const batch = {
    number: 12,
    url: `https://${HOST}/acme/meter/-/merge_requests/12`,
    branch: "infinitary-batch/3fa9c1d2",
    headSha: head,
    title: "chore: merge 2 approved changes",
    squashMessage: "- fix(parser): read dates with a time zone\n- feat(export): add a CSV export",
  };
  const merging = () =>
    forgeAnswering(({ method, path }) =>
      method === "PUT" && path === `${API}/merge_requests/12/merge`
        ? Response.json({ iid: 12, state: "merged", sha: head, merge_commit_sha: merged })
        : notFound(),
    );

  it("merges without squash at the batch's version, so each change keeps its commit", async () => {
    const { forge, calls } = merging();
    expect(await forge.putIn(batch, head, "merge")).toEqual({ sha: merged, mergedHead: head });
    expect(calls.map((call) => call.body)).toEqual([
      {
        sha: head,
        squash: false,
        merge_commit_message: `chore: merge 2 approved changes\n\n${batch.squashMessage}`,
      },
    ]);
  });

  // Intent: the receipt repair preserves the source version from the requested
  // merge request's fallback, never from another request returned by the host.
  it("carries the actual source version from a fallback read of this request", async () => {
    const delivered = "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d";
    const { forge, calls } = forgeAnswering(({ method, path }) => {
      if (method === "PUT" && path === `${API}/merge_requests/12/merge`)
        return Response.json({ iid: 12, state: "merging" });
      if (method === "GET" && path === `${API}/merge_requests/12`)
        return Response.json({
          iid: 12,
          state: "merged",
          sha: delivered,
          merge_commit_sha: merged,
        });
      return notFound();
    });
    expect(await forge.putIn(batch, head, "merge")).toEqual({ sha: merged, mergedHead: delivered });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `PUT ${API}/merge_requests/12/merge`,
      `GET ${API}/merge_requests/12`,
    ]);
  });

  it("does not use a successful write response naming another request", async () => {
    const { forge, calls } = forgeAnswering(({ method, path }) => {
      if (method === "PUT" && path === `${API}/merge_requests/12/merge`)
        return Response.json({ iid: 99, state: "merged", sha: head, merge_commit_sha: merged });
      if (method === "GET" && path === `${API}/merge_requests/12`)
        return Response.json({ iid: 12, state: "opened", sha: head });
      return notFound();
    });
    await expect(forge.putIn(batch, head, "merge")).rejects.toThrow("did not confirm the merge");
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `PUT ${API}/merge_requests/12/merge`,
      `GET ${API}/merge_requests/12`,
    ]);
  });

  it("does not use a fallback merged response naming another request", async () => {
    const { forge, calls } = forgeAnswering(({ method, path }) => {
      if (method === "PUT" && path === `${API}/merge_requests/12/merge`)
        return Response.json({ iid: 12, state: "merging" });
      if (method === "GET" && path === `${API}/merge_requests/12`)
        return Response.json({ iid: 99, state: "merged", sha: head, merge_commit_sha: merged });
      return notFound();
    });
    await expect(forge.putIn(batch, head, "merge")).rejects.toThrow();
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `PUT ${API}/merge_requests/12/merge`,
      `GET ${API}/merge_requests/12`,
    ]);
  });

  it("squashes when no way is named, as a change's own merge request merges", async () => {
    const { forge, calls } = merging();
    const own = {
      ...batch,
      title: "fix(parser): read dates with a time zone",
      squashMessage: "- Dates with a time zone are read as written.",
    };
    await forge.putIn(own, head, "squash");
    expect(calls.map((call) => call.body)).toEqual([
      {
        sha: head,
        squash: true,
        squash_commit_message:
          "fix(parser): read dates with a time zone\n\n- Dates with a time zone are read as written.",
      },
    ]);
  });
});

describe("a pushed branch with no merge request on GitLab", () => {
  const head = "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0";
  const branch = { url: null, branch: "fm/task-parser", headSha: head };

  it("reads the checks of its commit's own pipelines, and asks for no merge request", async () => {
    const { forge, calls } = forgeAnswering(({ path, query }) => {
      if (path === `${API}/pipelines` && query.includes(`sha=${head}`))
        return Response.json([
          {
            id: 8841,
            project_id: 7,
            sha: head,
            ref: "fm/task-parser",
            status: "failed",
            source: "push",
          },
        ]);
      // GitLab names the pipeline's own project by its number; its jobs are read there.
      if (path === "/api/v4/projects/7/pipelines/8841/jobs")
        return Response.json([
          {
            id: 5501,
            name: "unit",
            status: "failed",
            allow_failure: false,
            started_at: "2026-11-10T18:02:11Z",
            finished_at: "2026-11-10T18:05:40Z",
          },
          { id: 5502, name: "lint", status: "success", allow_failure: false },
        ]);
      if (path === `${API}/repository/commits/${head}/statuses`) return Response.json([]);
      return notFound();
    });

    const checks = await forge.checks(branch);
    expect(checks.complete).toBe(true);
    expect(checks.items.map((item) => [item.name, item.state])).toEqual([
      ["pipeline #8841 (branch)", "failure"],
      ["unit", "failure"],
      ["lint", "success"],
    ]);
    // INF-5097 piece 1's review: the pipeline's row sums up its jobs, so a batch's list of
    // checks that never ran takes its jobs and never the pipeline by name.
    expect(checks.items.map((item) => item.summary === true)).toEqual([true, false, false]);
    expect(calls.some((call) => call.path.includes("/merge_requests/"))).toBe(false);
  });

  it("reads a branch whose project runs no pipeline there as having no checks", async () => {
    const { forge } = forgeAnswering(({ path }) =>
      path === `${API}/pipelines` || path === `${API}/repository/commits/${head}/statuses`
        ? Response.json([])
        : notFound(),
    );
    expect(await forge.checks(branch)).toEqual({ items: [], complete: true });
  });
});

describe("clearing up after a batch on GitLab", () => {
  it("deletes the batch branch by its whole name, and takes one already gone as done", async () => {
    let gone = false;
    const { forge, calls } = forgeAnswering(() =>
      gone
        ? Response.json({ message: "404 Branch Not Found" }, { status: 404 })
        : new Response(null, { status: 204 }),
    );
    await forge.deleteBranch("infinitary-batch/3fa9c1d2");
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["DELETE", `${API}/repository/branches/${encodeURIComponent("infinitary-batch/3fa9c1d2")}`],
    ]);
    gone = true;
    await expect(forge.deleteBranch("infinitary-batch/3fa9c1d2")).resolves.toBeUndefined();
  });

  it("says so when GitLab refuses to delete the branch", async () => {
    const { forge } = forgeAnswering(() =>
      Response.json({ message: "403 Forbidden" }, { status: 403 }),
    );
    await expect(forge.deleteBranch("infinitary-batch/3fa9c1d2")).rejects.toMatchObject({
      failure: "permission",
    });
  });

  it("closes a change's own merge request with a note saying where its work went", async () => {
    const { forge, calls } = forgeAnswering(({ method }) =>
      method === "POST"
        ? Response.json({ id: 9001 }, { status: 201 })
        : Response.json({ iid: 9, state: "closed" }),
    );
    const note = `This change merged as part of !12 (https://${HOST}/acme/meter/-/merge_requests/12), so this pull request is closed.`;
    await forge.closeWithNote(
      {
        number: 9,
        url: null,
        branch: "fm/task-parser",
        headSha: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
      },
      note,
    );
    expect(calls.map((call) => [call.method, call.path, call.body])).toEqual([
      ["POST", `${API}/merge_requests/9/notes`, { body: note }],
      ["PUT", `${API}/merge_requests/9`, { state_event: "close" }],
    ]);
  });
});

// Intent: a bug being fixed, in the words of its task: a batch's merge request opens "with
// complete, accessible change information when their combined stories exceed the host's
// description limit". The stories past the description are the app's own notes, read,
// written and deleted by id with the captain's sign-in, and never a person's or GitLab's own.
describe("the notes that carry a batch's stories on GitLab", () => {
  const stories = `${BATCH_STORIES_MARKER}\n\nStories of this batch's changes that did not fit in its description.`;

  it("reads only the signed-in person's notes that open with the app's mark, oldest first", async () => {
    const { forge, calls } = forgeAnswering(({ path }) =>
      path === "/api/v4/user"
        ? Response.json({ id: 41, username: "captain" })
        : Response.json([
            { id: 501, system: true, author: { id: 41 }, body: "added 1 commit" },
            { id: 502, system: false, author: { id: 41 }, body: stories },
            { id: 503, system: false, author: { id: 41 }, body: "Merging after the release." },
            { id: 504, system: false, author: { id: 77 }, body: stories },
          ]),
    );
    expect(await forge.ownComments(12, BATCH_STORIES_MARKER)).toEqual([{ id: 502, body: stories }]);
    expect(calls.map((call) => [call.method, call.path, call.query])).toEqual([
      ["GET", "/api/v4/user", ""],
      [
        "GET",
        `${API}/merge_requests/12/notes`,
        "?sort=asc&order_by=created_at&per_page=100&page=1",
      ],
    ]);
  });

  it("posts a new one, rewrites and deletes one by its id, and takes one already gone as done", async () => {
    let gone = false;
    const { forge, calls } = forgeAnswering(({ method }) =>
      method === "POST"
        ? Response.json({ id: 505 }, { status: 201 })
        : method === "PUT"
          ? Response.json({ id: 502 })
          : gone
            ? notFound()
            : new Response(null, { status: 204 }),
    );
    await forge.writeComment(12, stories);
    await forge.writeComment(12, stories, 502);
    await forge.deleteComment(12, 502);
    expect(calls.map((call) => [call.method, call.path, call.body])).toEqual([
      ["POST", `${API}/merge_requests/12/notes`, { body: stories }],
      ["PUT", `${API}/merge_requests/12/notes/502`, { body: stories }],
      ["DELETE", `${API}/merge_requests/12/notes/502`, undefined],
    ]);
    gone = true;
    await expect(forge.deleteComment(12, 502)).resolves.toBeUndefined();
  });
});

// Intent: the approved plan for batch controls, part 2: Stop cancels the queued or running
// pipelines at the stopped batch's version, its own branch's and its merge request's, as its
// checks count them; a finished pipeline, or another branch's, is left alone.
describe("cancelling a stopped batch's GitLab pipelines", () => {
  const BRANCH = "infinitary-batch/c71d5e90";
  const HEAD = "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0";
  const MERGED_RESULT = "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736";
  const BASE = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  const stopped = {
    number: 31,
    branch: BRANCH,
    headSha: HEAD,
    url: `https://${HOST}/acme/meter/-/merge_requests/31`,
  };
  const pipeline = (id: number, ref: string, sha: string, status: string) => ({
    id,
    project_id: 7,
    sha,
    ref,
    status,
    source: ref.startsWith("refs/merge-requests/") ? "merge_request_event" : "push",
  });
  const OF_REQUEST = [pipeline(502, "refs/merge-requests/31/merge", MERGED_RESULT, "pending")];
  const ON_HEAD = [
    pipeline(501, BRANCH, HEAD, "running"),
    pipeline(503, BRANCH, HEAD, "success"),
    // The same commit on another branch runs that branch's pipeline, not the batch's.
    pipeline(504, "main", HEAD, "running"),
  ];

  function hostAnswering(cancel: (id: number) => Response) {
    return forgeAnswering(({ method, path }) => {
      if (method === "GET" && path === `${API}/merge_requests/31/pipelines`)
        return Response.json(OF_REQUEST);
      if (method === "GET" && path === `${API}/pipelines`) return Response.json(ON_HEAD);
      if (method === "GET" && path === `/api/v4/projects/7/repository/commits/${MERGED_RESULT}`)
        return Response.json({ id: MERGED_RESULT, parent_ids: [BASE, HEAD] });
      const cancelled = /^\/api\/v4\/projects\/7\/pipelines\/(\d+)\/cancel$/.exec(path);
      if (method === "POST" && cancelled) return cancel(Number(cancelled[1]));
      return notFound();
    });
  }
  const cancelsOf = (calls: Call[]) =>
    calls.filter((call) => call.method === "POST").map((call) => call.path);

  it("cancels the batch's own pipelines not finished, its merged result's included, and none other", async () => {
    const { forge, calls } = hostAnswering((id) => Response.json({ id, status: "canceling" }));
    await expect(forge.cancelChecks(stopped)).resolves.toBeUndefined();
    expect(cancelsOf(calls)).toEqual([
      "/api/v4/projects/7/pipelines/501/cancel",
      "/api/v4/projects/7/pipelines/502/cancel",
    ]);
  });

  it("tries every pipeline before a refusal throws, naming how many GitLab refused", async () => {
    const { forge, calls } = hostAnswering((id) =>
      id === 501
        ? Response.json({ message: "403 Forbidden" }, { status: 403 })
        : Response.json({ id, status: "canceling" }),
    );
    await expect(forge.cancelChecks(stopped)).rejects.toMatchObject({
      failure: "refused",
      message: expect.stringContaining("did not cancel 1 of the pipelines"),
    });
    expect(cancelsOf(calls)).toHaveLength(2);
  });
});

// Intent: rejecting post-write identity proof must not rearm the batch's merge;
// the requested merge request alone can confirm the result after restart.
it.each(["write", "unmerged-write", "fallback", "unreadable"] as const)(
  "keeps the batch read-only after an unbound %s response",
  async (wrong) => {
    const home = setup({ merge: true, rebase: false, squash: false });
    const change = {
      taskId: "date-parser",
      branch: "inf/date-parser",
      head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
      title: "fix(parser): read dates with a time zone",
      body: "Read the written time zone.",
      at: 1000,
    };
    await home.approve(change);
    await home.pass();
    const approved = home.open();
    const number = approved.number;
    if (number === undefined) throw new Error("The batch must have a merge request");
    const { forge, calls } = forgeAnswering(({ method, path }) => {
      if (method === "PUT" && path === `${API}/merge_requests/${number}/merge`) {
        home.host.land(number, "merge");
        return Response.json({
          iid: wrong !== "fallback" ? number + 1 : number,
          state:
            wrong === "unmerged-write" ? "opened" : wrong !== "fallback" ? "merged" : "merging",
          sha: approved.head,
        });
      }
      if (method === "GET" && path === `${API}/merge_requests/${number}`) {
        if (wrong === "unreadable") return new Response("Temporarily unavailable", { status: 503 });
        return Response.json({
          iid: wrong === "fallback" ? number + 1 : number,
          state: wrong === "fallback" ? "merged" : "opened",
          sha: approved.head,
        });
      }
      return notFound();
    });
    vi.spyOn(home.forge, "putIn").mockImplementation((id, way, head) => forge.putIn(id, way, head));
    const readPull = home.forge.pull?.bind(home.forge);
    if (!readPull) throw new Error("The batch host must support merge readback");
    let stale = true;
    vi.spyOn(home.forge, "pull").mockImplementation(async (id) => {
      const pull = await readPull(id);
      return stale && pull.merged
        ? { ...pull, merged: false, state: "open", readiness: "clean" }
        : pull;
    });
    home.host.report([passed("build")]);
    home.host.ready("clean");
    await home.pass();
    await home.pass();
    await home.restart();
    await home.batches.answer(REPO, { action: "try-again", head: approved.head });
    await home.pass();
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(1);
    expect(home.open().hold).toBeUndefined();
    expect(home.open().branch).toBe(approved.branch);
    expect(home.heard.pushes).toHaveLength(1);
    expect(home.record().receipts).toEqual([]);
    expect(home.heard.settled).toEqual([]);
    expect(home.host.branches.get(approved.branch)).toBe(approved.head);
    stale = false;
    await home.pass();
    expect(home.heard.settled).toEqual([[change.taskId]]);
    expect(home.record().receipts).toEqual([
      expect.objectContaining({
        taskId: change.taskId,
        head: change.head,
      }),
    ]);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `PUT ${API}/merge_requests/${number}/merge`,
      `GET ${API}/merge_requests/${number}`,
    ]);
  },
);

// Intent: the captain's task goal, "so a crewmate need not rebase by hand before
// merging": a task's own merge request GitLab says is behind its target is rebased by the
// host, once, at the version that was checked, and the new version waits for its checks.
describe("a GitLab merge request that is behind its target", () => {
  const head = "c7e9d1f3b5a79d1c7e2a4b6f8091a3c5e7d9f1b3";
  const rebased = "5a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3";
  const change = {
    number: 12,
    url: `https://${HOST}/acme/meter/-/merge_requests/12`,
    branch: "inf/fix-dates",
    headSha: head,
    title: "fix(parser): read dates with a time zone",
  };
  const mr = `${API}/merge_requests/12`;
  const behind = { iid: 12, state: "opened", sha: head, detailed_merge_status: "need_rebase" };
  const accepted = () => Response.json({ rebase_in_progress: true }, { status: 202 });

  it("is rebased once and read until GitLab says it ended, then answers its new version", async () => {
    let reads = 0;
    const { forge, calls } = forgeAnswering(({ method, path, query }) => {
      if (method === "PUT" && path === `${mr}/rebase`) return accepted();
      if (method === "GET" && path === mr) {
        if (!query) return Response.json(behind);
        reads += 1;
        return Response.json(
          reads === 1
            ? { iid: 12, sha: head, rebase_in_progress: true }
            : { iid: 12, sha: rebased, rebase_in_progress: false },
        );
      }
      return notFound();
    });
    expect(await forge.bringUpToDate(change, head)).toEqual({ headSha: rebased });
    expect(calls.map(({ method, path, query }) => `${method} ${path}${query}`)).toEqual([
      `GET ${mr}`,
      `PUT ${mr}/rebase`,
      `GET ${mr}?include_rebase_in_progress=true`,
      `GET ${mr}?include_rebase_in_progress=true`,
    ]);
  });

  it("writes nothing when the request moved since the checked version", async () => {
    const { forge, calls } = forgeAnswering(({ path }) =>
      path === mr ? Response.json({ ...behind, sha: rebased }) : notFound(),
    );
    await expect(forge.bringUpToDate(change, head)).rejects.toThrow("nothing was rebased");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("refuses with GitLab's own words when the rebase fails", async () => {
    const { forge } = forgeAnswering(({ method, path, query }) => {
      if (method === "PUT") return accepted();
      if (path === mr && !query) return Response.json(behind);
      return path === mr
        ? Response.json({
            iid: 12,
            sha: head,
            rebase_in_progress: false,
            merge_error: "Rebase failed: conflict",
          })
        : notFound();
    });
    await expect(forge.bringUpToDate(change, head)).rejects.toThrow(
      "could not rebase !12: Rebase failed: conflict",
    );
  });

  it("is uncertain, never sent again, when GitLab does not say it ended or the answer is lost", async () => {
    const stuck = forgeAnswering(({ method, path, query }) => {
      if (method === "PUT") return accepted();
      if (path === mr && !query) return Response.json(behind);
      // Not in progress but still the old version: GitLab has not started it.
      return path === mr
        ? Response.json({ iid: 12, sha: head, rebase_in_progress: false })
        : notFound();
    });
    await expect(stuck.forge.bringUpToDate(change, head)).rejects.toMatchObject({
      outcome: "uncertain",
    });
    expect(stuck.calls.filter((call) => call.method === "PUT")).toHaveLength(1);

    // A read that does not say the rebase ended is no confirmation, even at a new version.
    const silent = forgeAnswering(({ method, path, query }) => {
      if (method === "PUT") return accepted();
      if (path === mr && !query) return Response.json(behind);
      return path === mr ? Response.json({ iid: 12, sha: rebased }) : notFound();
    });
    await expect(silent.forge.bringUpToDate(change, head)).rejects.toMatchObject({
      outcome: "uncertain",
    });

    const lost = forgeAnswering(({ method, path }) =>
      method === "PUT"
        ? Response.json({ message: "bad gateway" }, { status: 502 })
        : path === mr
          ? Response.json(behind)
          : notFound(),
    );
    await expect(lost.forge.bringUpToDate(change, head)).rejects.toMatchObject({
      outcome: "uncertain",
    });
    expect(lost.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  it("never rebases from a merge: a 405 stays a plain refusal that carries its status", async () => {
    const { forge, calls } = forgeAnswering(({ method, path }) =>
      method === "PUT" && path === `${mr}/merge`
        ? Response.json({ message: "405 Method Not Allowed" }, { status: 405 })
        : notFound(),
    );
    await expect(forge.putIn(change, head, "rebase")).rejects.toMatchObject({ status: 405 });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([`PUT ${mr}/merge`]);
  });
});
