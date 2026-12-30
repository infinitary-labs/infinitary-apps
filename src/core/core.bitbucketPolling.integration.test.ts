import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BitbucketCloud,
  CLOUD_API,
  CLOUD_PROJECT,
  type CloudPull,
} from "../../tests/helpers/bitbucketCloud";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../tests/helpers/taskDelivery";
import { type Core, startCore } from "./index";
import type { TypedWake } from "./orchestrator/wakes";
import { InboxStore } from "./storage/inboxStore";
import { seedTask } from "./tasks/seedTask";
import { git } from "./workspace/git";
import { seedProject } from "./workspace/seedProject";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * Outside request #3575: the app's polling of open Bitbucket Cloud pull
 * requests used up the account's 1,000 calls an hour, and went on after the
 * 429, so the allowance never came back. The booted core's own watches read a
 * stand-in Bitbucket that counts every call, by the clocks the app reads on:
 * a round each 30 seconds and the minute's pass.
 */
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const PROJECT_API = `/repositories/${CLOUD_PROJECT}`;

let core: Core;
let cloud: BitbucketCloud;
let start: number;

const taskOf = (pull: CloudPull) => `notes-${pull.id}`;
const deliveryOf = (pull: CloudPull) => core.services.tasks.get(taskOf(pull))?.delivery;
/** The wakes handed to each task's conversation, which no model opens here. */
let steered: { taskId: string; wake: TypedWake }[];
const outcomes = (taskId: string) =>
  steered.flatMap(({ taskId: to, wake: { facts } }) =>
    to === taskId && facts?.kind === "checks-settled" ? [facts.outcome] : [],
  );

beforeEach(async () => {
  start = Date.now() + HOUR;
  // Before the boot: what counts calls keeps the clock it was made with.
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const home = scratchDir("infinitary-bitbucket-polling-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("CFFIXED_USER_HOME", home);
  vi.stubEnv("INFINITARY_CLAUDE_CLI", "/nonexistent-test-claude");
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("INFINITARY_BITBUCKET_API_URL", CLOUD_API);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  cloud = new BitbucketCloud(() => Date.now());
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(cloud.fetch));
  core = await startCore(fakeHost(home).host);
  await core.services.forges.signInWithKey({
    kind: "bitbucket",
    address: "bitbucket.org",
    key: "ATATT3xFfGF0disposable_first-key=0A1B2C3D",
  });
  seedProject(core.services.recordDatabase, {
    id: "field-notes",
    name: "field-notes",
    path: scratchDir("infinitary-field-notes-"),
    origin: `https://bitbucket.org/${CLOUD_PROJECT}.git`,
    delivery: "direct-pr",
  });
  steered = [];
  vi.spyOn(core.services.supervisor.steer, "steerInternal").mockImplementation(
    async (taskId, wake) => {
      steered.push({ taskId, wake: wake as TypedWake });
      return "recorded-queued";
    },
  );
  cloud.calls.length = 0;
}, 60_000);

afterEach(async () => {
  vi.useRealTimers();
  await core.dispose();
  await core.services.workspace.poolSettled();
  await core.services.workspace.deletionsSettled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}, 60_000);

/** A task for the pull request: its checks watched, or `parked` with them finished and read at the start. */
function watching(pull: CloudPull, parked = false): CloudPull {
  const { tasks } = core.services;
  const id = taskOf(pull);
  seedTask(tasks, {
    id,
    title: `Keep field notes ${pull.id}`,
    status: "idle",
    repoId: "field-notes",
    branch: pull.branch,
    worktreeDir: core.services.repos.get("field-notes")?.path,
  });
  const since = start - MINUTE;
  tasks.turns.markIdle(id, { at: since });
  const checks = {
    headSha: pull.head,
    items: [{ name: "unit-tests", state: "success" as const }],
    at: start,
    absenceDeclared: false,
  };
  seedDelivery(tasks, id, {
    headSha: pull.head,
    prNumber: pull.id,
    prUrl: `https://bitbucket.org/${CLOUD_PROJECT}/pull-requests/${pull.id}`,
    ...(parked
      ? { ci: "green", ciAt: start, checks }
      : {
          ci: "pending",
          ciAt: since,
          ciWatch: { head: pull.head, since, nextAt: start, tries: 0 },
        }),
  });
  return pull;
}

/** The project's folder as a clone holding `branch`, one commit past main; its fetches read a folder here. */
async function projectInGit(branch: string): Promise<{ main: string; head: string }> {
  const project = core.services.repos.get("field-notes");
  if (!project?.path || !project.origin) throw new Error("the project has no folder");
  const hosted = scratchDir("infinitary-field-notes-hosted-");
  await git(hosted, ["init", "--quiet", "--bare", "--initial-branch=main"]);
  const run = (...args: string[]) => git(project.path, args);
  await run("init", "--quiet", "--initial-branch=main");
  await run("config", "user.name", "Field team");
  await run("config", "user.email", "field@example.test");
  await run("remote", "add", "origin", project.origin);
  await run("config", `url.${hosted}.insteadOf`, project.origin);
  await run("commit", "--quiet", "--allow-empty", "-m", "docs: start the field notes");
  await run("checkout", "--quiet", "-b", branch);
  await run("commit", "--quiet", "--allow-empty", "-m", "feat: keep field notes");
  await run("push", "--quiet", "origin", "main", branch);
  return { main: await run("rev-parse", "main"), head: await run("rev-parse", branch) };
}

/** Looks from `from` to before `to` minutes in, as the app's two clocks bring them; the calls each made. */
async function drive(from: number, to: number, before: (minute: number) => void = () => {}) {
  const { supervisor } = core.services;
  const looks: { minute: number; calls: number }[] = [];
  for (let half = from * 2; half < to * 2; half++) {
    const at = start + half * 30 * SECOND;
    const made = cloud.calls.length;
    before(half / 2);
    vi.setSystemTime(at);
    await supervisor.watch.pollRounds(at);
    if (half % 2 === 0) {
      vi.setSystemTime(at + 11 * SECOND);
      supervisor.settling.kept.reconcileMergeAuthorizations(at + 11 * SECOND);
      await supervisor.watch.pollCheckWatches(at + 11 * SECOND);
    }
    looks.push({ minute: half / 2, calls: cloud.calls.length - made });
  }
  return looks;
}

describe("the calls a watched Bitbucket pull request costs (#3575)", () => {
  it("reads one with running checks in two calls a round, under 250 an hour", async () => {
    const pull = watching(cloud.pull(12));
    const looks = await drive(0, 60);
    // The first round also reads the pull request's full commit id, which never changes.
    expect(cloud.answered(start, start + HOUR)).toBe(241);
    expect(looks.map(({ calls }) => calls)).toEqual([3, ...Array<number>(119).fill(2)]);
    expect(cloud.since(cloud.calls.length - 2)).toEqual([
      `GET ${PROJECT_API}/pullrequests/12`,
      `GET ${PROJECT_API}/commit/${pull.head}/statuses`,
    ]);
  }, 60_000);

  it("reads a parked one in three calls each five minutes", async () => {
    const pull = watching(cloud.pull(12, { checks: "SUCCESSFUL" }), true);
    await drive(0, 60);
    const from = cloud.calls.length;
    await drive(60, 65);
    expect(cloud.since(from)).toEqual([
      `GET ${PROJECT_API}/pullrequests/12`,
      `GET ${PROJECT_API}/commit/${pull.head}/statuses`,
      `GET ${PROJECT_API}/pullrequests/12/mergeability/checks`,
    ]);
    expect(cloud.answered(start, start + HOUR)).toBeLessThanOrEqual(3 * 12 + 1);
  }, 60_000);

  it("keeps thirty running ones inside the 1,000 calls of every hour, refused none", async () => {
    cloud.limit = 1000;
    for (let id = 1; id <= 30; id++) watching(cloud.pull(id));
    const looks = await drive(0, 110);
    expect(cloud.refused()).toHaveLength(0);
    const last = looks.filter(({ calls }) => calls > 0).at(-1)?.minute ?? 0;
    expect(last).toBeGreaterThanOrEqual(104);
    expect(cloud.answered(start + 50 * MINUTE, start + 110 * MINUTE)).toBeGreaterThan(500);
  }, 120_000);

  it("reads the main branch for a failure's wait each five minutes, not each minute", async () => {
    const { tasks } = core.services;
    seedTask(tasks, { id: "fix-main", title: "Fix the main branch", status: "idle" });
    seedTask(tasks, {
      id: "waits",
      title: "Keep the map",
      status: "running",
      repoId: "field-notes",
    });
    const head = "b".repeat(40);
    seedDelivery(tasks, "waits", {
      headSha: head,
      ci: "red",
      ciRepair: {
        version: 1,
        runs: [],
        diagnoses: [
          {
            headSha: head,
            check: "unit-tests",
            classification: "baseline-blocked",
            evidence: "The same assertion fails on main.",
            dependencyTask: "fix-main",
            at: start,
          },
        ],
      } as never,
    });
    await drive(0, 30);
    const reads = cloud.calls.filter(({ path }) => path.includes("/refs/branches/main"));
    expect(reads.map(({ at }) => Math.floor((at - start) / MINUTE))).toEqual([
      0, 5, 10, 15, 20, 25,
    ]);
    cloud.main.checks = "SUCCESSFUL";
    await drive(30, 35);
    expect(steered).toMatchObject([
      { taskId: "waits", wake: { facts: { kind: "main-check-observed", sha: cloud.main.head } } },
    ]);
  }, 60_000);
});

describe("a Bitbucket refusal that names no time to wait (#3575)", () => {
  it("stops every watch on the sign-in, waits twice as long each time, and reads again once it answers", async () => {
    const pulls = [1, 2, 3].map((id) => watching(cloud.pull(id)));
    watching(cloud.pull(4, { checks: "SUCCESSFUL" }), true);
    await drive(0, 10);
    cloud.spentUntil = start + 40 * MINUTE;
    await drive(10, 60);
    const refused = cloud.refused();
    const minutes = [...new Set(refused.map(({ at }) => Math.floor((at - start) / MINUTE)))];
    // One minute, then two, four, eight and sixteen: five tries while it stays spent.
    expect(minutes).toHaveLength(5);
    const gaps = minutes.slice(1).map((minute, at) => minute - (minutes[at] ?? 0));
    for (const [at, least] of [1, 2, 4, 8].entries())
      expect(gaps[at]).toBeGreaterThanOrEqual(least);
    expect(refused.length).toBeLessThanOrEqual(5 * 4);
    expect(cloud.answered(start + 42 * MINUTE, start + 60 * MINUTE)).toBeGreaterThan(0);
    for (const pull of pulls) {
      expect(deliveryOf(pull)?.ciWatch?.head).toBe(pull.head);
      expect(deliveryOf(pull)?.ciAt).toBeGreaterThan(start + 42 * MINUTE);
    }
  }, 60_000);

  /** A pull request whose merge the person approved, tried again at `retryAt` after a refusal. */
  async function approvedPull(retryAt: number): Promise<CloudPull> {
    const { main, head } = await projectInGit("inf/notes-1");
    cloud.main.head = main;
    const approved = watching(cloud.pull(1, { head, checks: "SUCCESSFUL" }), true);
    seedDelivery(core.services.tasks, taskOf(approved), {
      mergeAuthorization: {
        version: 1,
        id: "auth-1",
        generation: 1,
        issuer: "captain",
        at: start,
        card: { id: "card-1", offerId: "offer-1", actionId: "merge" },
        target: {
          repoId: "field-notes",
          host: "bitbucket.org",
          owner: "field-team",
          name: "field-notes",
          prNumber: 1,
          branch: approved.branch,
          delivery: "direct-pr",
          method: "squash",
        },
        approvedHead: approved.head,
        lineage: [],
        proceedWithOpen: false,
        status: "standing",
        after: "continue",
        waiting: { on: "transient", head: approved.head, at: start },
        retryAt,
      },
    });
    return approved;
  }

  it("sends a merge the person approved before any watch reads again", async () => {
    // Its own next try is far off.
    const approved = await approvedPull(start + 5 * HOUR);
    for (const id of [2, 3]) watching(cloud.pull(id));
    cloud.spentUntil = start + 30 * SECOND;
    await drive(0, 1);
    expect(cloud.refused().length).toBeGreaterThan(0);
    const from = cloud.calls.length;
    await drive(1, 2);
    await vi.waitFor(() => expect(approved.state).toBe("MERGED"), 20_000);
    await drive(2, 10);
    const after = cloud.since(from);
    const merged = after.indexOf(`POST ${PROJECT_API}/pullrequests/1/merge`);
    const polled = after.findIndex((call) => /pullrequests\/[23]$/.test(call));
    expect(merged).toBeGreaterThanOrEqual(0);
    expect(polled).toBeGreaterThan(merged);
  }, 60_000);

  it("sends an approved merge again when the merge itself was the call refused", async () => {
    const approved = await approvedPull(start);
    cloud.spentAtMergeMs = 3 * MINUTE;
    const waits = () => deliveryOf(approved)?.mergeAuthorization;
    await drive(0, 1);
    await vi.waitFor(() => expect(waits()?.retryAt).toBeGreaterThan(start + SECOND), 20_000);
    expect(waits()?.waiting?.on).toBe("transient");
    await drive(4, 5);
    await vi.waitFor(() => expect(approved.state).toBe("MERGED"), 20_000);
  }, 60_000);
});

describe("what a watched Bitbucket pull request still tells (#3575)", () => {
  it("tells checks finishing within a round", async () => {
    const pull = watching(cloud.pull(12));
    await drive(0, 5);
    expect(outcomes(taskOf(pull))).toEqual([]);
    pull.checks = "SUCCESSFUL";
    await drive(5, 6);
    expect(deliveryOf(pull)?.ci).toBe("green");
    expect(outcomes(taskOf(pull))).toEqual(["finished"]);
  }, 60_000);

  it("reads a pushed version's checks, by that version's full id", async () => {
    const pull = watching(cloud.pull(12));
    await drive(0, 5);
    pull.head = "c".repeat(40);
    await drive(5, 6);
    expect(deliveryOf(pull)?.headSha).toBe(pull.head);
    expect(deliveryOf(pull)?.ciWatch?.head).toBe(pull.head);
  }, 60_000);

  it.each([
    ["while its checks run", false],
    ["while it is parked", true],
  ])(
    "tells a merge made on Bitbucket %s",
    async (_when, parked) => {
      const pull = watching(cloud.pull(12, parked ? { checks: "SUCCESSFUL" } : {}), parked);
      await drive(0, 5);
      pull.state = "MERGED";
      await drive(5, 11);
      expect(deliveryOf(pull)?.ci).toBe("merged");
      const inbox = new InboxStore(core.services.recordDatabase);
      expect(inbox.woken(taskOf(pull), `external-merge:12:${pull.head}`)).toBe(true);
    },
    60_000,
  );

  it("tells a conflict once its checks finish", async () => {
    const pull = watching(cloud.pull(12, { conflicts: true }));
    await drive(0, 5);
    pull.checks = "SUCCESSFUL";
    await drive(5, 6);
    expect(deliveryOf(pull)?.ciWatch).toBeUndefined();
    expect(outcomes(taskOf(pull))).toEqual(["conflict"]);
  }, 60_000);
});
