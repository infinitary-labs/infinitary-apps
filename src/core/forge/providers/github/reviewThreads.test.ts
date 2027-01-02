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
import { ForgeAllowanceSpent } from "../../forge";
import { CallsHeld } from "../../hostCalls";
import { GitHubForge } from "./githubForge";

// Intent: issue #3259 and the approved upstream findings on PR #3669. The disposable server
// speaks the GitHub GraphQL review-thread shapes; no real sign-in or pull request is changed.
const OWNER = "octo";
const REPO = "invites";
const PULL = 12;
const BRANCH = "inf/expire-invites";
const PULL_ID = "PR_kwDOABcD984AFgHI";
const THREAD = "PRRT_kwDOABcD9854mj2T";
const NEIGHBOR = "PRRT_kwDOABcD9854mj3U";
const CURSOR = "Y3Vyc29yOnYyOpK5MjAyNi0xMS0xNVQxNjo0MDowMFo=";

type HostRefusal = { body: object; status?: number; headers?: Record<string, string> };

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  host: "github.com" | "github.example.test",
  {
    source,
    moveBeforeSend = false,
    holdMutation = false,
    sideEffect = false,
  }: {
    source?: string;
    moveBeforeSend?: boolean;
    holdMutation?: boolean;
    sideEffect?: boolean;
  } = {},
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
    unclear: null as "partial" | "partial-permission" | "wrong-thread" | "wrong-state" | null,
    rejectMutation: undefined as HostRefusal | undefined,
    rejectTarget: undefined as HostRefusal | undefined,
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
    const reply = (data: object, status = 200, headers?: Record<string, string>) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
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
    if (operation === "ReviewThreadTarget") {
      if (facts.rejectTarget) {
        const { body, status, headers } = facts.rejectTarget;
        return reply(body, status, headers);
      }
      const withLink = query.includes("comments(first: 1)");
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
          node: {
            ...permissions(facts.returnedId),
            pullRequest: { id: facts.threadPullId },
            ...(withLink ? { comments: { nodes: [{ url: commentUrl }] } } : {}),
          },
        },
      });
    }
    const resolution = query.match(/\b(resolveReviewThread|unresolveReviewThread)\(/)?.[1];
    if (resolution && typeof variables.id === "string" && resolved.has(variables.id)) {
      if (facts.rejectMutation) {
        const { body, status, headers } = facts.rejectMutation;
        return reply(body, status, headers);
      }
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
          : facts.unclear === "partial-permission"
            ? { errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }] }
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
    shape: {
      kind: "fix",
      deliverable: "change",
      ...(sideEffect ? { side_effect: true, side_effect_moment: "merge" } : {}),
    },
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
      fetch: async (input, init) => {
        if (holdMutation && String(init?.body).includes("mutation SetReviewThread"))
          throw new CallsHeld("The account's share is held until its allowance resets.");
        return fetch(input, init);
      },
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

it.each([false, true])(
  "applies outside-write consent to both directions (side-effect task: %s)",
  async (sideEffect) => {
    const h = await fixture("github.com", { sideEffect });
    for (const [resolution, prior, mutation] of [
      ["resolve", false, "resolveReviewThread"],
      ["unresolve", true, "unresolveReviewThread"],
    ] as const) {
      h.resolved.set(THREAD, prior);
      const before = h.requests.length;
      const result = h.set.run({ pullNumber: PULL, threadId: THREAD, resolution });
      if (sideEffect) {
        await expect(result).rejects.toMatchObject({
          beforeSend: true,
          message: expect.stringMatching(/needs approval.*on GitHub/),
        });
        expect(h.requests.slice(before).map(({ operation }) => operation)).toEqual([
          "ReviewThreadTarget",
        ]);
        expect(h.resolved.get(THREAD)).toBe(prior);
      } else {
        expect(JSON.parse((await result).text)).toEqual({
          id: THREAD,
          isResolved: !prior,
          changed: true,
        });
        expect(h.changes.at(-1)).toEqual({ id: THREAD, resolution: mutation });
      }
    }
  },
);

it("keeps GitHub's unknown-node reason and tells the caller how to select an ID", async () => {
  const h = await fixture("github.com");
  const missing = "PRRT_kwDOABcD9854mj4V";
  const reason = `Could not resolve to a node with the global id of '${missing}'`;
  h.facts.rejectTarget = {
    body: {
      data: { repository: { pullRequest: { id: PULL_ID } }, node: null },
      errors: [{ type: "NOT_FOUND", message: reason }],
    },
  };
  const result = h.set.run({ pullNumber: PULL, threadId: missing, resolution: "resolve" });
  await expect(result).rejects.toThrow(reason);
  await expect(result).rejects.toThrow(
    "List the review threads for this pull request and use an id from that list.",
  );
  expect(h.requests.map(({ operation }) => operation)).toEqual(["ReviewThreadTarget"]);
});

it("gives the selected thread's link when GitHub says the viewer cannot resolve it", async () => {
  const h = await fixture("github.com");
  h.facts.canResolve = false;
  await expect(
    h.set.run({ pullNumber: PULL, threadId: THREAD, resolution: "resolve" }),
  ).rejects.toThrow(`Leave the thread unchanged and give the person its link: ${h.commentUrl}`);
  expect(h.requests.map(({ operation }) => operation)).toEqual(["ReviewThreadTarget"]);
});

it("keeps GitHub's reason when reading the target is denied", async () => {
  const h = await fixture("github.com");
  const reason = "Resource not accessible by integration";
  h.facts.rejectTarget = { body: { errors: [{ type: "FORBIDDEN", message: reason }] } };
  const result = h.set.run({ pullNumber: PULL, threadId: THREAD, resolution: "resolve" });
  await expect(result).rejects.toThrow(reason);
  await expect(result).rejects.toThrow(
    "Leave the thread unchanged and give the person its link if you have it.",
  );
  expect(h.requests.map(({ operation }) => operation)).toEqual(["ReviewThreadTarget"]);
});

// Review findings: the caller must distinguish a held call, a host refusal, and an uncertain write.
it("keeps a call held at the transport boundary distinct from an uncertain write", async () => {
  const h = await fixture("github.com", { holdMutation: true });
  await expect(
    h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" }),
  ).rejects.toMatchObject({ name: "CallsHeld", beforeSend: true });
  expect(h.requests.map(({ operation }) => operation)).toEqual(["ReviewThreadTarget"]);
});

it.each<{ label: string; response: HostRefusal; said: string; resetAt?: number }>([
  {
    label: "primary allowance with no error type",
    response: {
      body: { errors: [{ message: "API rate limit exceeded" }] },
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798646400" },
    },
    said: "API rate limit exceeded",
    resetAt: 1798646400000,
  },
  {
    label: "secondary limit with no error type",
    response: {
      body: {
        data: { resolveReviewThread: null },
        errors: [{ message: "You have exceeded a secondary rate limit." }],
      },
      headers: { "x-ratelimit-remaining": "4921" },
    },
    said: "exceeded a secondary rate limit",
  },
  {
    label: "typed GraphQL rate limit",
    response: {
      body: { errors: [{ type: "RATE_LIMITED", message: "GraphQL rate limit exceeded" }] },
    },
    said: "GraphQL rate limit exceeded",
  },
])("keeps the GraphQL $label as a rate-limit refusal", async ({ response, said, resetAt }) => {
  const h = await fixture("github.com");
  h.facts.rejectMutation = response;
  const result = h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" });
  await expect(result).rejects.toBeInstanceOf(ForgeAllowanceSpent);
  await expect(result).rejects.toMatchObject({
    message: expect.stringContaining(said),
    ...(resetAt === undefined ? {} : { resetAt }),
  });
  expect(h.requests.map(({ operation }) => operation)).toEqual([
    "ReviewThreadTarget",
    "SetReviewThread",
  ]);
});

it.each([
  {
    label: "HTTP 403",
    response: { status: 403, body: { message: "Resource not accessible by integration" } },
  },
  {
    label: "GraphQL permission error with no mutation payload",
    response: {
      body: {
        data: { resolveReviewThread: null },
        errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }],
      },
    },
  },
])("classifies $label as a definite refusal", async ({ response }) => {
  const h = await fixture("github.com");
  h.facts.rejectMutation = response;
  await expect(
    h.set.run({ pullNumber: 12, threadId: THREAD, resolution: "resolve" }),
  ).rejects.toMatchObject({
    outcome: "failed",
    failure: "permission",
    message: expect.stringMatching(
      /Resource not accessible by integration.*give the person its link: https:\/\//s,
    ),
  });
  expect(h.requests.map(({ operation }) => operation)).toEqual([
    "ReviewThreadTarget",
    "SetReviewThread",
  ]);
});

it.each(["partial", "partial-permission", "wrong-thread", "wrong-state"] as const)(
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
