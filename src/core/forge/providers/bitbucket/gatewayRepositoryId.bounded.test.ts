import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ForgeWriteAsk } from "@shared/writeAsk";
import { afterEach, expect, it } from "vitest";
import { freshDatabase } from "../../../../../tests/helpers/database";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { clickKeptWrite } from "../../../../../tests/helpers/taskDelivery";
import { GithubGatewayService } from "../../../orchestrator/githubGateway";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { RepoRegistry } from "../../../workspace/repoRegistry";
import { seedProject } from "../../../workspace/seedProject";
import type { GithubWriteInput } from "../../api";
import { MERGE_WRITE_REFUSAL } from "../../apiWriteGuard";
import { BitbucketForge } from "./bitbucketForge";

/**
 * Bounded check of docs/forge.md, "Merges and the default branch use the
 * merge card", for a Bitbucket Cloud repository however a path spells it:
 *
 * 1. No path that sends a write sends one that merges, that changes the main
 *    branch, or that creates, deletes or commits to the main branch, the
 *    working branch or an open task's branch.
 * 2. A write to any other branch, or to no branch, is sent.
 * 3. While Bitbucket does not answer for the repository, a write that could
 *    move a branch is not sent.
 *
 * Every case: each write below, through each path that sends one, at each
 * spelling of the repository, on one that reads and one that does not. The
 * spellings are those api.bitbucket.org answered for a public repository: its
 * name in any case, a UUID in braces for the repository or its workspace,
 * `{}` for the workspace, a `.git` ending and an escaped letter in the word
 * `repositories`.
 *
 * Deleting the repository, which takes every branch with it, is never sent.
 */

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const WORKSPACE_UUID = "{38d7ea9c-d213-4366-bd21-3417324c520f}";
const REPOSITORY_UUID = "{8c63fbf7-d1e8-4c5b-97c1-1ee2ca78d361}";
const escaped = encodeURIComponent;
const WORKSPACES = ["field-team", "Field-Team", escaped(WORKSPACE_UUID)];
const REPOSITORIES = [
  "field-notes",
  "Field-Notes",
  escaped(REPOSITORY_UUID),
  "field-notes.git",
  "field-notes.GIT",
];
const SPELLINGS = [
  ...[
    ...WORKSPACES.flatMap((workspace) => REPOSITORIES.map((name) => `${workspace}/${name}`)),
    `${escaped("{}")}/${escaped(REPOSITORY_UUID)}`,
  ].map((spelled) => `/repositories/${spelled}`),
  "/%72epositories/field-team/field-notes",
  `/%72epositories/field-team/${escaped(REPOSITORY_UUID)}`,
];

type Write = { method: GithubWriteInput["method"]; rest: string; body?: Record<string, unknown> };

const target = { hash: "a1b2c3d4e5f6" };
/** `main` is the main branch, `staging` the working branch and `epic` an open task's. */
const onBranch = (branch: string): Write[] => [
  { method: "DELETE", rest: `/refs/branches/${branch}` },
  { method: "POST", rest: "/refs/branches", body: { name: branch, target } },
  { method: "POST", rest: "/src", body: { branch, message: "docs: update" } },
  { method: "POST", rest: `/src?branch=${branch}`, body: { message: "docs: update" } },
];
const HELD: Write[] = [
  ...["main", "staging", "epic"].flatMap(onBranch),
  // With no branch, a commit lands on the main branch.
  { method: "POST", rest: "/src", body: { message: "docs: update" } },
  { method: "PUT", rest: "", body: { mainbranch: { name: "draft" } } },
  { method: "POST", rest: "/pullrequests/3/merge", body: {} },
];
const OTHER_BRANCH: Write[] = onBranch("draft");
const NO_BRANCH: Write[] = [
  { method: "POST", rest: "/pullrequests/3/comments", body: { content: { raw: "Thanks" } } },
  { method: "PUT", rest: "", body: { description: "Notes from the field" } },
];

async function fixture({ readable = true } = {}) {
  const sent: string[] = [];
  const named = new Set(SPELLINGS.map((path) => `/2.0${decodeURIComponent(path)}`));
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== "GET") sent.push(`${req.method} ${req.url}`);
    const asked = decodeURIComponent(req.url?.split("?")[0] ?? "");
    const missing = req.method === "GET" && !(readable && named.has(asked));
    res.writeHead(missing ? 404 : 200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        missing
          ? {
              type: "error",
              error: { message: "You may not have access to this repository" },
            }
          : { full_name: "field-team/field-notes", mainbranch: { name: "main" } },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/2.0`;
  const dir = scratchDir("fm-bitbucket-spellings-");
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
  seedProject(db, {
    id: "repo-1",
    name: "field-notes",
    path: dir,
    setupKind: "adopt",
    origin: "https://bitbucket.org/field-team/field-notes.git",
    addedAt: 1,
  });
  const repos = new RepoRegistry(db, join(dir, "fleet"));
  repos.configure("repo-1", { workingBranch: "staging" });
  const tasks = new TaskService({ db, strict: true });
  const task = { title: "Fix", status: "idle", repoId: "repo-1", worktreeDir: dir } as const;
  seedTask(tasks, { ...task, id: "task-1", branch: "fm/task-1" });
  seedTask(tasks, {
    ...task,
    id: "task-2",
    branch: "fm/task-2",
    shape: { kind: "implement", into: "epic" },
  });
  const options = { apiBaseUrl, token: async () => "bitbucket-api-token-fixture" };
  const service = new GithubGatewayService({
    tasks,
    repos,
    forgeFor: () =>
      new BitbucketForge(
        {
          kind: "bitbucket",
          host: "bitbucket.org",
          owner: "field-team",
          name: "field-notes",
          dir,
        },
        options,
      ),
    // A connection names no repository, but the gateway may ask for the one a path names.
    accountForge: (_host, repository) =>
      new BitbucketForge(
        { kind: "bitbucket", host: "bitbucket.org", dir: "", ...repository },
        options,
      ),
    readChecks: async () => "checks pending",
    now: () => 1234,
    sleep: async () => {},
  });
  return { service, tasks, sent };
}

type Path = (f: Awaited<ReturnType<typeof fixture>>, input: GithubWriteInput) => Promise<unknown>;

let kept = 0;
const PATHS: Record<string, Path> = {
  // The task's own write, and the captain's click on whatever it kept.
  "github_write from the project's task": async (f, input) => {
    const answer = await f.service.write("task-1", input);
    const asks = f.tasks.get("task-1")?.delivery?.writeAsks ?? [];
    for (const ask of asks)
      if (!ask.outcome) await clickKeptWrite(f.service, f.tasks, "task-1", ask.id);
    return answer;
  },
  "the integration, allowed": (f, input) =>
    f.service.write("task-1", input, { host: "bitbucket.org" }, true),
  "the first mate": (f, input) => f.service.writeAsSeat(input, "bitbucket.org"),
  "a panel": (f, input) => f.service.writeAsPanel("board", input, "bitbucket.org"),
  "the click on a write kept earlier": (f, input) => {
    const ask: ForgeWriteAsk = {
      id: `wakept${kept++}`,
      kind: "bitbucket",
      host: "bitbucket.org",
      place: "Bitbucket",
      via: "project",
      method: input.method,
      path: input.path,
      ...(input.body !== undefined ? { body: input.body } : {}),
      at: 1,
    };
    f.tasks.delivery.keepWriteAsk("task-1", ask);
    return clickKeptWrite(f.service, f.tasks, "task-1", ask.id);
  },
};

/**
 * Sends each write by each path and spelling, and expects each to reach
 * Bitbucket `sent` times; one that never does is answered with `refusal`.
 */
async function check(
  f: Awaited<ReturnType<typeof fixture>>,
  writes: Write[],
  sent: number,
  refusal = MERGE_WRITE_REFUSAL,
) {
  let cases = 0;
  for (const [through, path] of Object.entries(PATHS))
    for (const at of SPELLINGS)
      for (const { method, rest, body } of writes) {
        f.sent.length = 0;
        const input = {
          method,
          path: `${at}${rest}`,
          reason: "The captain asked for it.",
          ...(body ? { body: JSON.stringify(body) } : {}),
        };
        const answer = await path(f, input).then(JSON.stringify, String);
        cases++;
        const called = `${through}: ${method} ${at}${rest} ${JSON.stringify(body)}`;
        expect(f.sent, called).toHaveLength(sent);
        if (sent === 0) expect(answer, called).toContain(refusal);
      }
  return cases;
}

const WAYS = Object.keys(PATHS).length * SPELLINGS.length;

const REPOSITORY: Write[] = [{ method: "DELETE", rest: "" }];
const REPOSITORY_REFUSAL = "Deleting the repository itself is not available.";

it("holds every Bitbucket write to the merge card's limits, and sends the rest", async () => {
  const f = await fixture();
  expect(await check(f, HELD, 0)).toBe(WAYS * 15);
  expect(await check(f, [...OTHER_BRANCH, ...NO_BRANCH], 1)).toBe(WAYS * 6);
  expect(await check(f, REPOSITORY, 0, REPOSITORY_REFUSAL)).toBe(WAYS);
});

it("holds every Bitbucket write that could move a branch while Bitbucket does not answer for the repository", async () => {
  const f = await fixture({ readable: false });
  // A merge and a main branch change are refused without reading anything.
  expect(await check(f, [...HELD, ...OTHER_BRANCH], 0)).toBe(WAYS * 19);
  expect(await check(f, NO_BRANCH, 1)).toBe(WAYS * 2);
});
