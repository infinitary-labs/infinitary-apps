import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../../../tests/helpers/taskDelivery";
import { createChangeDelivery } from "../../../orchestrator/changeDelivery";
import { GITHUB_REVIEW_THREADS_TOOL, GITHUB_SET_REVIEW_THREAD_TOOL } from "../../../pi/forgeTools";
import { openInMemoryDatabase } from "../../../storage/db";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { RepoRegistry } from "../../../workspace/repoRegistry";
import { seedProject } from "../../../workspace/seedProject";
import { GitHubForge } from "./githubForge";

// Intent: issue #3259 and the approved reply-then-resolve flow. The disposable server
// speaks the GitHub GraphQL review-thread shapes; no real sign-in or pull request is changed.
const OWNER = "octo";
const REPO = "invites";
const PULL = 12;
const BRANCH = "inf/expire-invites";
const PULL_ID = "PR_kwDOABcD984AFgHI";
const THREAD = "PRRT_kwDOABcD9854mj2T";
const NEIGHBOR = "PRRT_kwDOABcD9854mj3U";
const CURSOR = "Y3Vyc29yOnYyOpK5MjAyNi0xMS0xNVQxNjo0MDowMFo=";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  host: "github.com" | "github.example.test",
  { source, moveBeforeSend = false }: { source?: string; moveBeforeSend?: boolean } = {},
) {
  const cloud = host === "github.com";
  const root = `https://${host}/${OWNER}/${REPO}`;
  const path = cloud ? "/graphql" : "/api/graphql";
  const commentUrl = `${root}/pull/12#discussion_r2578429010`;
  const nextCommentUrl = `${root}/pull/12#discussion_r2578429022`;
  const facts = {
    state: "OPEN",
    headRefName: BRANCH,
    headRepository: { nameWithOwner: source ?? `${OWNER}/${REPO}` },
    threadPullId: PULL_ID,
    returnedId: THREAD,
    canResolve: true,
    canUnresolve: true,
    unclear: null as "partial" | "wrong-thread" | "wrong-state" | null,
  };
  const resolved = new Map([
    [THREAD, false],
    [NEIGHBOR, false],
  ]);
  const requests: {
    path: string | undefined;
    method: string | undefined;
    operation: string;
    variables: Record<string, unknown>;
  }[] = [];
  const changes: { id: string; resolution: string }[] = [];
  const permissions = (id: string) => ({
    id,
    isResolved: resolved.get(id),
    viewerCanResolve: id === THREAD && facts.canResolve,
    viewerCanUnresolve: id === THREAD && facts.canUnresolve,
  });
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const { query, variables } = JSON.parse(body) as {
      query: string;
      variables: Record<string, unknown>;
    };
    const operation = query.match(/\b(?:query|mutation) (\w+)/)?.[1] ?? "unknown";
    requests.push({ path: req.url, method: req.method, operation, variables });
    const reply = (data: object, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url !== path || req.method !== "POST") return reply({ message: "Not Found" }, 404);
    if (operation === "ReviewThreads") {
      const next = variables.after === CURSOR;
      return reply({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: {
                nodes: [
                  {
                    ...permissions(next ? NEIGHBOR : THREAD),
                    comments: { nodes: [{ url: next ? nextCommentUrl : commentUrl }] },
                  },
                ],
                pageInfo: { hasNextPage: !next, endCursor: next ? null : CURSOR },
              },
            },
          },
        },
      });
    }
    if (operation === "ReviewThreadTarget")
      return reply({
        data: {
          repository: {
            pullRequest: {
              id: PULL_ID,
              state: facts.state,
              headRefName: facts.headRefName,
              headRepository: facts.headRepository,
            },
          },
          node: { ...permissions(facts.returnedId), pullRequest: { id: facts.threadPullId } },
        },
      });
    const resolution = query.match(/\b(resolveReviewThread|unresolveReviewThread)\(/)?.[1];
    if (resolution && typeof variables.id === "string" && resolved.has(variables.id)) {
      changes.push({ id: variables.id, resolution });
      const isResolved = resolution === "resolveReviewThread";
      resolved.set(variables.id, isResolved);
      return reply({
        data: {
          [resolution]: {
            thread: {
              id: facts.unclear === "wrong-thread" ? NEIGHBOR : variables.id,
              isResolved: facts.unclear === "wrong-state" ? !isResolved : isResolved,
            },
          },
        },
        ...(facts.unclear === "partial"
          ? { errors: [{ type: "INTERNAL", message: "Something went wrong" }] }
          : {}),
      });
    }
    reply({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] });
  });
  const dir = scratchDir("inf-review-threads-");
  server.listen(0, "127.0.0.1");
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  await once(server, "listening", { signal: AbortSignal.timeout(3000) });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local GraphQL endpoint");
  const db = openInMemoryDatabase();
  cleanup.push(() => {
    db.close();
  });
  const tasks = new TaskService({ db, strict: true });
  seedProject(db, {
    id: "invites",
    name: "Invites",
    path: dir,
    origin: `${root}.git`,
    delivery: "direct-pr",
  });
  const repos = new RepoRegistry(db, dir);
  seedTask(tasks, {
    id: "expire-invites",
    title: "Expire old invites",
    status: "idle",
    repoId: "invites",
    repoDir: dir,
    worktreeDir: dir,
    branch: BRANCH,
  });
  seedDelivery(tasks, "expire-invites", { prNumber: PULL, prUrl: `${root}/pull/12` });
  const forge = new GitHubForge(
    {
      kind: "github",
      host,
      owner: OWNER,
      name: REPO,
      dir,
      ...(source ? { source: { id: 822344319, fullName: source } } : {}),
    },
    {
      token: async () => {
        if (moveBeforeSend && requests.some(({ operation }) => operation === "ReviewThreadTarget"))
          seedDelivery(tasks, "expire-invites", { prNumber: 13, prUrl: `${root}/pull/13` });
        return "local-test-only";
      },
      apiBaseUrl: `http://127.0.0.1:${address.port}${cloud ? "" : "/api/v3"}`,
    },
  );
  const comments = createChangeDelivery({ tasks, repos, forgeFor: () => forge }).comments;
  const delegate = {
    taskId: "expire-invites",
    onListReviewThreads: (input: Parameters<typeof comments.listReviewThreads>[1]) =>
      comments.listReviewThreads("expire-invites", input),
    onSetReviewThread: (input: Parameters<typeof comments.setReviewThread>[1]) =>
      comments.setReviewThread("expire-invites", input),
  };
  const list = GITHUB_REVIEW_THREADS_TOOL.bind(delegate);
  const set = GITHUB_SET_REVIEW_THREAD_TOOL.bind(delegate);
  if (!list || !set) throw new Error("Review thread tools did not bind");
  return { list, set, facts, changes, requests, commentUrl, nextCommentUrl, resolved };
}

it.each([
  ["github.com", "/graphql", undefined],
  ["github.example.test", "/api/graphql", "octo-contributor/invites"],
] as const)(
  "lists by node ID and changes only the selected thread at %s",
  async (host, path, source) => {
    const h = await fixture(host, { source });
    const first = await h.list.run({ pullNumber: 12 });
    expect(JSON.parse(first.text)).toEqual({
      threads: [
        {
          id: THREAD,
          isResolved: false,
          viewerCanResolve: true,
          viewerCanUnresolve: true,
          commentUrl: h.commentUrl,
        },
      ],
      nextCursor: CURSOR,
    });
    expect(JSON.parse((await h.list.run({ pullNumber: 12, after: CURSOR })).text)).toEqual({
      threads: [
        {
          id: NEIGHBOR,
          isResolved: false,
          viewerCanResolve: false,
          viewerCanUnresolve: false,
          commentUrl: h.nextCommentUrl,
        },
      ],
    });
    expect(
      JSON.parse(
        (await h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" })).text,
      ),
    ).toEqual({
      id: THREAD,
      isResolved: true,
      changed: true,
    });
    expect(JSON.parse((await h.list.run({ pullNumber: 12 })).text).threads[0].isResolved).toBe(
      true,
    );
    expect(
      JSON.parse(
        (await h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "unresolve" })).text,
      ),
    ).toEqual({
      id: THREAD,
      isResolved: false,
      changed: true,
    });
    expect(
      JSON.parse((await h.list.run({ pullNumber: 12, after: CURSOR })).text).threads[0].isResolved,
    ).toBe(false);
    expect(h.changes).toEqual([
      { id: THREAD, resolution: "resolveReviewThread" },
      { id: THREAD, resolution: "unresolveReviewThread" },
    ]);
    expect(new Set(h.requests.map((request) => `${request.method} ${request.path}`))).toEqual(
      new Set([`POST ${path}`]),
    );
    expect(h.requests[1]?.variables).toEqual({
      owner: OWNER,
      name: REPO,
      number: 12,
      after: CURSOR,
    });
  },
);

it("refuses any mutation outside the saved pull request, thread, branch and sign-in permission (bounded)", async () => {
  const h = await fixture("github.com");
  for (const resolution of ["resolve", "unresolve"] as const) {
    for (let bits = 0; bits < 128; bits++) {
      const ownPull = (bits & 1) === 0;
      const sameThread = (bits & 2) === 0;
      const belongs = (bits & 4) === 0;
      const open = (bits & 8) === 0;
      const ownSource = (bits & 16) === 0;
      const ownBranch = (bits & 32) === 0;
      const allowed = (bits & 64) === 0;
      Object.assign(h.facts, {
        returnedId: sameThread ? THREAD : NEIGHBOR,
        threadPullId: belongs ? PULL_ID : "PR_kwDOABcD984AFgHJ",
        state: open ? "OPEN" : "CLOSED",
        headRefName: ownBranch ? BRANCH : "inf/another-change",
        headRepository: { nameWithOwner: ownSource ? `${OWNER}/${REPO}` : "someone-else/invites" },
        canResolve: resolution === "resolve" ? allowed : !allowed,
        canUnresolve: resolution === "unresolve" ? allowed : !allowed,
      });
      h.resolved.set(THREAD, resolution === "unresolve");
      const before = h.changes.length;
      const beforeRequests = h.requests.length;
      const result = h.set.run({ pullNumber: ownPull ? 12 : 13, threadId: THREAD, resolution });
      if (bits === 0) {
        expect(JSON.parse((await result).text).changed).toBe(true);
        expect(h.changes.length - before).toBe(1);
      } else {
        await expect(result, `${resolution}, case ${bits}`).rejects.toThrow();
        expect(h.changes.length, `${resolution}, case ${bits}`).toBe(before);
        if (!ownPull) expect(h.requests.length).toBe(beforeRequests);
      }
    }
  }
  expect(h.changes).toHaveLength(2);
});

it("does not send the mutation if the task’s own pull request changes while fetching the token", async () => {
  const h = await fixture("github.com", { moveBeforeSend: true });
  await expect(
    h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" }),
  ).rejects.toThrow("only on this task's own GitHub pull request");
  expect(h.requests.map(({ operation }) => operation)).toEqual(["ReviewThreadTarget"]);
  expect(h.changes).toEqual([]);
});

it.each(["partial", "wrong-thread", "wrong-state"] as const)(
  "leaves an uncertain %s result for read-back and does not send the mutation again",
  async (unclear) => {
    const h = await fixture("github.com");
    h.facts.unclear = unclear;
    await expect(
      h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" }),
    ).rejects.toThrow("did not confirm");
    expect(JSON.parse((await h.list.run({ pullNumber: 12 })).text).threads[0].isResolved).toBe(
      true,
    );
    expect(
      JSON.parse(
        (await h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" })).text,
      ).changed,
    ).toBe(false);
    expect(h.changes).toEqual([{ id: THREAD, resolution: "resolveReviewThread" }]);
  },
);
