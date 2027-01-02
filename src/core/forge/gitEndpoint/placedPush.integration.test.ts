import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { OpenedPushHead } from "@shared/gitPush";
import { parseInvokeRequest } from "@shared/ipc";
import type { MergeReview } from "@shared/mergeReview";
import { expect, test, vi } from "vitest";
import { computerSelectors } from "../../../../tests/helpers/accountSelectors";
import { freshDatabase } from "../../../../tests/helpers/database";
import { cleanGitEnv, startGitHttpHost } from "../../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../../tests/helpers/taskDelivery";
import { WorkRequestAbortedError } from "../../devices/homeLink";
import { helperGitPushBranches } from "../../helper/gitPushBranches";
import { WorkingCopies } from "../../helper/workingCopies";
import { taskPushBranchesOf } from "../../homeProjectGit";
import { gitRouteParameters } from "../../hostEnv";
import { appPathsFor } from "../../paths";
import { PI_CONTROL_PROFILE } from "../../pi/controlProfile";
import { PlacedSessions } from "../../placed/placedSessions";
import { WorkDevices } from "../../placed/workDevices";
import { seedTask } from "../../tasks/seedTask";
import { TaskService } from "../../tasks/taskService";
import { RepoRegistry } from "../../workspace/repoRegistry";
import { seedProject } from "../../workspace/seedProject";
import { openGitRoute } from "./openGitRoute";

const exec = promisify(execFile);
const HOST = "github.com";
const SOURCE = "contributor/reader";
const PROJECT = "example/reader";
const TASK = "document-analysis";
const HELPER = "work-computer";
const ASSIGNED = "inf/update-document-analysis";

const STACK = [
  "job-foundations",
  "document-job",
  "start-groundwork",
  "start-analysis",
  "start-analyses",
] as const;

const REFERENCE = "maintainer/other-fix";
const UNKNOWN_HEAD = "release-notes";
const EDITABLE_HEAD = "correct-reader-date";

// Budget: the restart scenario's sequential Git calls take 3.9 s in the Mac diagnostic run.
vi.setConfig({ testTimeout: 20_000 });

const origin = (name: string) => `https://${HOST}/${name}.git`;

function records(dir: string) {
  const db = freshDatabase();
  const repos = new RepoRegistry(db, join(dir, "fleet"));
  const project = seedProject(db, {
    id: "reader",
    name: "Reader",
    path: join(dir, "reader"),
    origin: origin(PROJECT),
    delivery: "direct-pr",
  });
  const tasks = new TaskService({ db, repos });
  seedTask(tasks, {
    id: TASK,
    title: "Update document analysis",
    status: "running",
    repoId: project.id,
    repoDir: project.path,
    worktreeDir: join(dir, "client"),
    deviceId: HELPER,
    branch: ASSIGNED,
    shape: { kind: "fix", into: "release" },
  });
  const read = taskPushBranchesOf(tasks, repos);
  return { db, tasks, read };
}

type ReviewVersion = Pick<MergeReview, "number" | "headSha">;

function review(branch: string, { number, headSha }: ReviewVersion): MergeReview {
  return {
    id: `mr${number}`,
    kind: "github",
    host: HOST,
    owner: "example",
    name: "reader",
    number,
    headSha,
    base: "main",
    branch,
    method: "squash",
    title: "Update document analysis",
    at: number,
  };
}

type PushRecords = Pick<ReturnType<typeof records>, "tasks" | "read">;

type HelperFixture = PushRecords & { offline?: () => boolean };

function checkedPushes(dir: string, { tasks, read, offline }: HelperFixture) {
  const selectors = computerSelectors(() => null);
  const placed = new PlacedSessions({
    tasks,
    taskPushBranches: read,
    paths: appPathsFor(join(dir, "home")),
    devices: new WorkDevices(),
    profiles: { pi: PI_CONTROL_PROFILE },
    deviceName: () => "Work computer",
    projectName: () => "Reader",
    broadcastEvent: () => {},
    now: Date.now,
    selectors: () => selectors,
  });
  const copies = new WorkingCopies(join(dir, "work"));
  const branches = helperGitPushBranches({
    copies,
    homeChanges: () => ["git-push-branches"],
    taskStay: () => undefined,
    ask: async (channel, args) => {
      if (offline?.()) throw new WorkRequestAbortedError(false, undefined);
      expect(channel).toBe("inf:work:git-push-branches");
      const [input] = parseInvokeRequest("inf:work:git-push-branches", args);
      return placed.answer(HELPER, "inf:work:git-push-branches", input);
    },
  });
  return { placed, branches, copies };
}

function gitClient(dir: string) {
  const env = {
    ...cleanGitEnv(),
    HOME: dir,
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Contributor",
    GIT_AUTHOR_EMAIL: "contributor@example.test",
    GIT_COMMITTER_NAME: "Contributor",
    GIT_COMMITTER_EMAIL: "contributor@example.test",
  };
  const client = join(dir, "client");
  mkdirSync(client);
  const git = async (args: string[], extra = {}) =>
    (await exec("git", args, { cwd: client, env: { ...env, ...extra } })).stdout.trim();
  return git;
}

const TOKEN = "local-fixture-sign-in";
const AUTH = `Basic ${Buffer.from(`contributor:${TOKEN}`).toString("base64")}`;
const ref = (branch: string) => `refs/heads/${branch}`;

function endpoint(dir: string, upstream: string) {
  return openGitRoute({
    dir: join(dir, "work", "git-endpoint"),
    helper: join(import.meta.dirname, "../../../../resources/git-credential-infinitary"),
    packaged: true,
    signIns: {
      gitSignIn: async () => ({ user: "contributor", token: TOKEN }),
      routedGitHosts: () => [HOST],
      noteGit: () => {},
      rejected: () => {},
      keyOn: (host) => host,
      keyServing: ({ host }) => host,
      loginsOn: () => ["contributor"],
    },
    resetHosts: () => [HOST],
    upstream: () => ({ origin: upstream }),
  });
}

// A task's assigned fork branch and attached heads must survive a helper restart without local ownership records.
test("a restarted helper updates its assigned fork branch and the stack in their source repositories", async () => {
  const dir = scratchDir("infinitary-placed-git-");
  const { db, tasks, read } = records(dir);
  const git = gitClient(dir);
  let offline = false;
  const { placed, branches } = checkedPushes(dir, { tasks, read, offline: () => offline });
  const host = await startGitHttpHost((authorization) => authorization === AUTH);
  let route = await endpoint(dir, host.origin);
  try {
    route.attach({ taskPushBranches: branches });
    host.setRoot(dir);
    await git(["init", "-b", "main"]);
    await git(["commit", "--allow-empty", "-m", "Document reading base"]);
    const base = await git(["rev-parse", "HEAD"]);
    for (const name of [SOURCE, PROJECT]) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      const remote = join(dir, `${name}.git`);
      await git(["clone", "--bare", ".", remote]);
      await git([
        "push",
        remote,
        ...[ASSIGNED, ...STACK, REFERENCE, UNKNOWN_HEAD, EDITABLE_HEAD, "release"].map(
          (branch) => `HEAD:${ref(branch)}`,
        ),
      ]);
    }
    await git(["config", `branch.${ASSIGNED}.infinitarytask`, TASK]);
    await git(["config", `branch.${REFERENCE}.infinitarytask`, TASK]);
    const stack: OpenedPushHead[] = STACK.map((branch, index) => ({
      kind: "github",
      host: HOST,
      owner: "example",
      name: "reader",
      number: index + 10,
      branch,
      headRepo: branch === STACK[4] ? SOURCE : PROJECT,
    }));
    const checkedOnly = { ...review(REFERENCE, { number: 20, headSha: base }), headRepo: PROJECT };
    seedDelivery(tasks, TASK, {
      publicationOrigin: origin(PROJECT),
      publicationPushOrigin: origin(SOURCE),
      openedPushHeads: stack,
      mergeReviews: [
        checkedOnly,
        {
          ...review(EDITABLE_HEAD, { number: 22, headSha: base }),
          headRepo: SOURCE,
          maintainerEditsAllowed: true,
        },
        { ...review(UNKNOWN_HEAD, { number: 21, headSha: base }), opened: true },
      ],
      checkTarget: checkedOnly,
    });
    route.close();
    route = await endpoint(dir, host.origin);
    expect(existsSync(join(dir, "work", "task-branches", `${TASK}.json`))).toBe(false);
    expect(existsSync(join(dir, "work", "git-endpoint", "created.json"))).toBe(false);
    const crew = {
      GIT_CONFIG_PARAMETERS: gitRouteParameters().join(" "),
      INFINITARY_GIT_KEY: route.endpoint.taskKey(TASK),
    };
    const tip = (name: string, branch: string) =>
      git(["ls-remote", origin(name), ref(branch)], crew);
    await git(["commit", "--allow-empty", "-m", "Update document analysis"]);
    const update = await git(["rev-parse", "HEAD"]);
    await expect(git(["push", origin(SOURCE), `HEAD:${ref(ASSIGNED)}`], crew)).rejects.toThrow(
      "the home could not confirm this task's branches",
    );
    expect(await tip(SOURCE, ASSIGNED)).toBe(`${base}\t${ref(ASSIGNED)}`);
    route.attach({ taskPushBranches: branches });
    await git(["push", origin(SOURCE), `HEAD:${ref(ASSIGNED)}`], crew);
    expect(await tip(SOURCE, ASSIGNED)).toBe(`${update}\t${ref(ASSIGNED)}`);
    await git(["commit", "--amend", "--allow-empty", "-m", "Rework document analysis"]);
    const replacement = await git(["rev-parse", "HEAD"]);
    const lease = `--force-with-lease=${ref(ASSIGNED)}:${update}`;
    const leased = (from: string) =>
      git(["push", lease, origin(SOURCE), `${from}:${ref(ASSIGNED)}`], crew);
    await leased("HEAD");
    await expect(leased("HEAD~1")).rejects.toThrow("stale info");
    expect(await tip(SOURCE, ASSIGNED)).toBe(`${replacement}\t${ref(ASSIGNED)}`);
    const upstreamHeads = STACK.slice(0, -1);
    await git(
      [
        "push",
        "--atomic",
        origin(PROJECT),
        ...upstreamHeads.map((branch) => `HEAD:${ref(branch)}`),
      ],
      crew,
    );
    await git(
      ["push", origin(SOURCE), `HEAD:${ref(STACK[4])}`, `HEAD:${ref(EDITABLE_HEAD)}`],
      crew,
    );
    expect(await tip(SOURCE, EDITABLE_HEAD)).toBe(`${replacement}\t${ref(EDITABLE_HEAD)}`);
    for (const { branch, headRepo } of stack)
      expect(await tip(headRepo, branch)).toBe(`${replacement}\t${ref(branch)}`);
    for (const [wrongRepo, branch] of [
      [SOURCE, STACK[0]],
      [PROJECT, STACK[4]],
      [PROJECT, ASSIGNED],
      [PROJECT, UNKNOWN_HEAD],
      [PROJECT, EDITABLE_HEAD],
    ] as const) {
      await expect(git(["push", origin(wrongRepo), `HEAD:${ref(branch)}`], crew)).rejects.toThrow(
        "did not create or declare",
      );
      expect(await tip(wrongRepo, branch)).toBe(`${base}\t${ref(branch)}`);
    }
    await git(["commit", "--allow-empty", "-m", "Add queue notes"]);
    await expect(
      git(
        [
          "push",
          origin(PROJECT),
          `HEAD:${ref(STACK[0])}`,
          `HEAD:${ref(REFERENCE)}`,
          "HEAD:main",
          "HEAD:release",
          "HEAD:refs/tags/reader-v1",
        ],
        crew,
      ),
    ).rejects.toThrow("working branch");
    for (const branch of [REFERENCE, "main", "release"])
      expect(await tip(PROJECT, branch)).toBe(`${base}\t${ref(branch)}`);
    expect(await git(["ls-remote", origin(PROJECT), "refs/tags/reader-v1"], crew)).toBe("");
    expect(await tip(PROJECT, STACK[0])).toBe(`${replacement}\t${ref(STACK[0])}`);

    // Outside review of PR #2403: an offline helper keeps its legacy note and locally created branches.
    const notes = join(dir, "work", "task-branches");
    mkdirSync(notes, { recursive: true });
    writeFileSync(
      join(notes, `${TASK}.json`),
      JSON.stringify({ branch: ASSIGNED, origin: origin(PROJECT) }),
    );
    offline = true;
    const draft = ref("inf/reading-follow-up");
    await git(["push", origin(SOURCE), `HEAD:${draft}`, `HEAD:${ref(ASSIGNED)}`], crew);
    const revised = await git(["rev-parse", "HEAD"]);
    expect(await tip(SOURCE, ASSIGNED)).toBe(`${revised}\t${ref(ASSIGNED)}`);
    await git(["commit", "--allow-empty", "-m", "Clarify the reading follow-up"]);
    const local = await git(["rev-parse", "HEAD"]);
    await git(["push", origin(SOURCE), `HEAD:${draft}`], crew);
    expect(await tip(SOURCE, "inf/reading-follow-up")).toBe(`${local}\t${draft}`);
    offline = false;
    tasks.close(TASK, { status: "dropped", reason: "discarded", actor: "captain" });
    await expect(git(["push", origin(SOURCE), `HEAD:${ref(ASSIGNED)}`], crew)).rejects.toThrow(
      "the home could not confirm this task's branches",
    );
    expect(await tip(SOURCE, ASSIGNED)).toBe(`${revised}\t${ref(ASSIGNED)}`);
  } finally {
    route.close();
    await host.close();
    await placed.stopCopies();
    db.close();
  }
});

// Outside review of PR #2403: fallback never overrides a refusal or a malformed live reply.
test("live rights require the assigned computer and fallback keeps old and new notes scoped", async () => {
  const dir = scratchDir("infinitary-placed-git-");
  const { db, tasks, read } = records(dir);
  const { placed, copies, branches } = checkedPushes(dir, { tasks, read });
  const notes = join(dir, "work", "task-branches");
  const destination = { host: HOST, repository: `${PROJECT}.git` };
  mkdirSync(notes, { recursive: true });
  writeFileSync(
    join(notes, `${TASK}.json`),
    JSON.stringify({
      branch: ASSIGNED,
      origin: origin(PROJECT),
      workingBranch: "release",
    }),
  );
  try {
    await expect(branches(TASK, destination)).resolves.toEqual({
      owned: [ASSIGNED],
      working: ["release"],
    });
    await expect(
      placed.answer("other-computer", "inf:work:git-push-branches", {
        task: TASK,
        destination,
      }),
    ).rejects.toThrow();
    tasks.close(TASK, { status: "dropped", reason: "discarded", actor: "captain" });
    await expect(branches(TASK, destination)).rejects.toThrow("closed");

    const ask = vi.fn<Parameters<typeof helperGitPushBranches>[0]["ask"]>(async () => {
      throw new WorkRequestAbortedError(false, undefined);
    });
    const withHomeChanges = (changes: string[] | null) =>
      helperGitPushBranches({ copies, ask, homeChanges: () => changes, taskStay: () => undefined });
    const unavailable = withHomeChanges(["git-push-branches"]);
    await expect(unavailable(TASK, { host: HOST, repository: SOURCE })).resolves.toEqual({
      owned: [ASSIGNED],
      working: [],
    });
    expect(ask.mock.calls).toHaveLength(1);
    expect(ask.mock.lastCall?.[2]).toBeInstanceOf(AbortSignal);

    ask.mockResolvedValueOnce({ owned: [ASSIGNED] });
    await expect(unavailable(TASK, destination)).rejects.toThrow();
    await expect(withHomeChanges(null)(TASK, destination)).resolves.toEqual({
      owned: [ASSIGNED],
      working: ["release"],
    });
    const old = withHomeChanges([]);
    await expect(old(TASK, destination)).resolves.toEqual({
      owned: [ASSIGNED],
      working: ["release"],
    });
    await expect(old(TASK, { host: HOST, repository: SOURCE })).resolves.toEqual({
      owned: [ASSIGNED],
      working: [],
    });
    await expect(old(TASK, { host: "git.example.test", repository: SOURCE })).resolves.toEqual({
      owned: [],
      working: [],
    });
    writeFileSync(
      join(notes, `${TASK}.json`),
      JSON.stringify({ branch: ASSIGNED, origin: origin(PROJECT), pushOrigin: origin(SOURCE) }),
    );
    await expect(old(TASK, destination)).resolves.toEqual({ owned: [], working: [] });
    await expect(old(TASK, { host: HOST, repository: SOURCE })).resolves.toEqual({
      owned: [ASSIGNED],
      working: [],
    });
    expect(ask.mock.calls).toHaveLength(2);
  } finally {
    await placed.stopCopies();
    db.close();
  }
});
