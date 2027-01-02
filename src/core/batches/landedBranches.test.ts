import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BatchChange, BatchRecord } from "@shared/batches";
import { englishOf, type Said } from "@shared/i18n/said";
import type { RepoView } from "@shared/repos";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitBatchHost } from "../../../tests/helpers/batchHost";
import {
  AT,
  change,
  dropCalls,
  everyDrop,
  type Host,
  host,
  PARSER,
  run,
} from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { type Forge, type ForgeChange, ForgeError } from "../forge";
import { cleanupsSettled } from "../workspace/git";
import { gitStarts } from "../workspace/gitStarts";
import { sameProject } from "../workspace/repoFolders";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { Batches } from "./batches";
import { type LandedBranch, LandedBranches, REFUSED_KEPT_MS } from "./landedBranches";
import { LEFTOVER_LOOK_MS } from "./leftovers";
import { merged } from "./line";
import type { OpenVersion, OpenWork } from "./taskReads";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/landed-branches.md): real git against a bare host.
vi.setConfig({ testTimeout: 60_000 });

// Intent: #2873, "delete each change's branch after its batch merges": a branch goes "only once
// its task has closed and only while it stands at the version the batch merged", and stays while
// "it moved; its task is open; an open pull request starts from it or goes into it; an open
// task's change builds on it; it is a fork's, the default branch, the project's working branch or
// a branch open work goes into; or a read failed". "A dropped connection is tried at the next
// look with a log line; a host's refusal gives one feed line per batch with the host's words, is
// tried daily and dropped after 7 days."

const REPO = "repo-meter";
/** Where the project says it lives, since only a known host takes batches; git reaches `Host.bare`. */
const ORIGIN = "https://github.com/mae/meter.git";
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupsSettled();
});

/** One project's looks over a saved list, with what the host and the tasks answer. */
function looking(
  at: Host,
  entries: LandedBranch[],
  says: {
    origin?: string;
    workingBranch?: string;
    live?: (taskId: string) => boolean;
    openWork?: OpenWork[];
    openVersions?: OpenVersion[];
    line?: Partial<BatchChange>[];
    from?: (branch: string) => Promise<boolean>;
    into?: (branch: string) => Promise<boolean>;
  } = {},
) {
  const clock = { now: AT };
  const notes: string[] = [];
  const failed: unknown[] = [];
  const origin = says.origin ?? at.bare;
  let record = {
    line: says.line ?? [],
    receipts: [],
    leftOut: [],
    ...(entries.length ? { landedBranches: entries } : {}),
  } as unknown as BatchRecord;
  const repo = () =>
    ({
      id: REPO,
      name: "meter",
      path: at.home,
      origin,
      ...(says.workingBranch ? { workingBranch: says.workingBranch } : {}),
      batch: record,
    }) as unknown as RepoView;
  const forge = {
    place: "GitHub",
    defaultBranch: async () => "main",
    changeFor: async (branch: string) =>
      (await says.from?.(branch)) ? ({ number: 9 } as ForgeChange) : null,
    hasChangeInto: async (branch: string) => (await says.into?.(branch)) ?? false,
    label: ({ number }: ForgeChange) => `#${number}`,
  } as unknown as Forge;
  const branches = new LandedBranches({
    options: {
      repos: {
        get: repo,
        list: () => [repo()],
        sameAddress: (a: string, b: string) => sameProject(a, b, []),
      } as unknown as RepoRegistry,
      now: () => clock.now,
      forgeFor: () => forge,
      live: says.live ?? (() => false),
      openWork: () => says.openWork ?? [],
      openVersions: () => says.openVersions ?? [],
      note: (said: Said) => void notes.push(englishOf(said)),
    },
    failed: (_repoId, caught) => void failed.push(caught),
    turn: (_repoId, work) => work(),
    record: () => record,
    save: (_repoId, next) => {
      record = next;
      return next;
    },
  });
  return {
    clock,
    notes,
    failed,
    left: () => record.landedBranches ?? [],
    look: async () => {
      branches.look(repo());
      await branches.settled(REPO);
    },
  };
}

const entry = (one: Pick<BatchChange, "taskId" | "branch" | "head">, at: Host, batch = 14) => ({
  taskId: one.taskId,
  branch: one.branch,
  head: one.head,
  origin: at.bare,
  batch,
  at: AT,
});

const heads = (at: Host) =>
  run(at.bare, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/").split("\n");

/** One small change pushed on its own branch. */
const small = (at: Host, name: string, from?: string) =>
  change(at, {
    taskId: name,
    title: `feat: ${name}`,
    files: { [`src/${name}.ts`]: `export const ${name} = 1;\n` },
    approvedAt: 1_000,
    ...(from ? { from } : {}),
  });

/** The facts that each keep a branch, any of which may hold at once. */
const FACTS = [
  "its task is open",
  "it moved",
  "it is gone",
  "a request starts from it",
  "a request goes into it",
  "an open task's record builds on it",
  "an open task's commits build on it",
  "open work goes into it",
  "it is the working branch",
  "a read fails",
] as const;
type Fact = (typeof FACTS)[number];

/**
 * A branch for every mix of `FACTS`, each with a merged version of its own, a commit on it and a
 * later push, written in one go: a thousand branches pushed one by one would take minutes.
 */
function everyMix(at: Host) {
  const main = run(at.bare, "rev-parse", "main");
  const mixes = Array.from({ length: 2 ** FACTS.length }, (_, bits) => ({
    branch: `fm/mix-${bits}`,
    facts: new Set<Fact>(FACTS.filter((_fact, index) => bits & (1 << index))),
  }));
  const commit = (ref: string, mark: number, from: string) =>
    `commit ${ref}\nmark :${mark}\ncommitter Ada Crew <ada@example.com> 1791000000 +0000\ndata ${ref.length}\n${ref}\nfrom ${from}\n\n`;
  const input = mixes.map(
    (_mix, index) =>
      commit(`refs/merged/${index}`, 3 * index + 1, main) +
      commit(`refs/builds/${index}`, 3 * index + 2, `:${3 * index + 1}`) +
      commit(`refs/later/${index}`, 3 * index + 3, `:${3 * index + 1}`),
  );
  execFileSync("git", ["-C", at.bare, "fast-import", "--quiet"], { input: input.join("") });
  const sha = new Map(
    run(at.bare, "for-each-ref", "--format=%(refname) %(objectname)")
      .split("\n")
      .map((row) => row.split(" ") as [string, string]),
  );
  execFileSync("git", ["-C", at.bare, "update-ref", "--stdin"], {
    input: mixes
      .flatMap(({ branch, facts }, index) =>
        facts.has("it is gone")
          ? []
          : [
              `create refs/heads/${branch} ${sha.get(`refs/${facts.has("it moved") ? "later" : "merged"}/${index}`)}\n`,
            ],
      )
      .join(""),
  });
  run(
    at.home,
    "fetch",
    "--quiet",
    "origin",
    "+refs/merged/*:refs/merged/*",
    "+refs/builds/*:refs/builds/*",
  );
  return mixes.map((mix, index) => ({
    ...mix,
    head: sha.get(`refs/merged/${index}`) as string,
    builds: sha.get(`refs/builds/${index}`) as string,
  }));
}

describe("the branch of a change its batch merged", () => {
  it("goes only when nothing keeps it, in every mix of what can", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const at = host();
    const mixes = everyMix(at);
    const before = heads(at);
    const main = run(at.home, "rev-parse", "origin/main");
    const listed: string[] = [];
    for (const { branch, facts, head, builds } of mixes) {
      const has = (fact: Fact) => facts.has(fact);
      const look = looking(at, [entry({ taskId: branch, branch, head }, at)], {
        live: () => has("its task is open"),
        ...(has("it is the working branch") ? { workingBranch: branch } : {}),
        openWork: [
          ...(has("an open task's record builds on it")
            ? [{ branch: "fm/recorded", onTask: branch }]
            : []),
          ...(has("open work goes into it") ? [{ into: branch }] : []),
        ],
        openVersions: [
          ...(has("an open task's commits build on it")
            ? [{ branch: "fm/builds", head: builds }]
            : []),
          { branch: "fm/beside", head: main },
        ],
        from: async () => {
          if (has("a read fails")) throw new ForgeError("refused", "GitHub answered 500");
          return has("a request starts from it");
        },
        into: async () => has("a request goes into it"),
      });
      await look.look();
      expect(look.failed).toEqual([]);
      expect(look.notes).toEqual([]);
      if (look.left().length) listed.push(branch);
    }
    const after = new Set(heads(at));
    const removed = before.filter((branch) => !after.has(branch));
    expect(removed).toEqual([mixes[0]?.branch]);
    // One kept for now stays on the list; one that moved, went or is the project's own leaves it.
    expect(listed).toEqual(
      mixes
        .filter(({ facts }) => {
          if (facts.has("it is the working branch")) return false;
          const byRecord =
            facts.has("its task is open") ||
            facts.has("an open task's record builds on it") ||
            facts.has("open work goes into it");
          return byRecord || (facts.size > 0 && !facts.has("it moved") && !facts.has("it is gone"));
        })
        .map(({ branch }) => branch),
    );
  });

  it("stays when it is the default branch", async () => {
    const at = host();
    const head = run(at.bare, "rev-parse", "main");
    const look = looking(at, [entry({ taskId: "task-main", branch: "main", head }, at)]);
    await look.look();
    expect(heads(at)).toContain("main");
    expect(look.notes).toEqual([]);
    expect(look.left()).toEqual([]);
  });

  it("stays when it is a fork's, though the project has a branch of that name and version", async () => {
    const at = host();
    const own = small(at, "own");
    const forked = { ...small(at, "forked"), fork: "ada/meter" };
    const record = merged(
      {
        line: [],
        receipts: [],
        leftOut: [],
        open: { number: 14, origin: at.bare, members: [own, forked] },
      } as unknown as BatchRecord,
      new Map(),
      AT,
    );
    const look = looking(at, record.landedBranches ?? []);
    await look.look();
    expect(heads(at)).toContain(forked.branch);
    expect(heads(at)).not.toContain(own.branch);
  });

  it("goes when the branch work goes into holds its commits, which every new branch then does", async () => {
    const at = host();
    const one = small(at, "whole");
    run(at.bare, "update-ref", "refs/heads/main", one.head);
    run(at.home, "fetch", "--quiet", "origin");
    const next = small(at, "next", one.head);
    const look = looking(at, [entry(one, at)], { openVersions: [next] });
    await look.look();
    expect(look.failed).toEqual([]);
    expect(heads(at)).not.toContain(one.branch);
  });

  it("stays while a version only the host has builds on it, asked once for any number of open tasks", async () => {
    const counts: number[] = [];
    for (const others of [0, 40]) {
      const at = host();
      const [one, two] = [small(at, "first"), small(at, "second")];
      const next = small(at, "next", one.head);
      const starts = vi.spyOn(gitStarts, "start");
      const look = looking(at, [entry(one, at), entry(two, at)], {
        openVersions: [
          next,
          { branch: "fm/gone", head: "a".repeat(40) },
          ...Array.from({ length: others }, (_, n) => ({
            branch: `fm/other-${n}`,
            head: run(at.home, "rev-parse", "origin/main"),
          })),
        ],
      });
      await look.look();
      // The look's fetch asks for a cleanup that starts gits of its own beside it.
      await cleanupsSettled();
      counts.push(starts.mock.calls.length);
      starts.mockRestore();
      expect(look.failed).toEqual([]);
      expect(heads(at)).toContain(one.branch);
      expect(heads(at)).not.toContain(two.branch);
      expect(look.left()).toEqual([entry(one, at)]);
    }
    expect(counts[0]).toBeGreaterThan(0);
    // The first look may also read git's version, which the app keeps for a while.
    expect(counts[1]).toBeLessThanOrEqual(counts[0] ?? 0);
  });

  it("goes when the project's address changed only in how git reaches it", async () => {
    const at = host();
    const one = small(at, "readdressed");
    const ssh = "git@github.com:mae/meter.git";
    for (const from of [dirname(ORIGIN), dirname(ssh)])
      run(at.home, "config", "--add", `url.${dirname(at.bare)}/.insteadOf`, `${from}/`);
    const look = looking(at, [{ ...entry(one, at), origin: ORIGIN }], { origin: ssh });
    await look.look();
    expect(heads(at)).not.toContain(one.branch);
    expect(look.left()).toEqual([]);
  });

  it("stays when the host does not answer which version it is at", async () => {
    const at = host();
    const one = small(at, "quiet");
    const away = `${at.bare}-away`;
    const look = looking(at, [{ ...entry(one, at), origin: away }], { origin: away });
    await look.look();
    expect(look.failed).toHaveLength(1);
    expect(look.left()).toHaveLength(1);
    expect(heads(at)).toContain(one.branch);
  });

  it("stays at a push that lands between the look and the delete", async () => {
    const at = host();
    const one = small(at, "raced");
    const look = looking(at, [entry(one, at)], {
      into: async () => {
        run(at.work, "commit", "--allow-empty", "--quiet", "-m", "later");
        run(at.work, "push", "--quiet", "origin", `HEAD:refs/heads/${one.branch}`);
        return false;
      },
    });
    await look.look();
    expect(run(at.bare, "rev-parse", one.branch)).toBe(run(at.work, "rev-parse", "HEAD"));
    expect(run(at.bare, "rev-parse", one.branch)).not.toBe(one.head);
    expect(look.notes).toEqual([]);
    expect(look.left()).toEqual([]);
  });

  it("is refused by the host in one feed line per batch, tried daily and left after 7 days", async () => {
    const at = host();
    const tries = join(dirname(at.bare), "tries");
    const hook = join(at.bare, "hooks", "pre-receive");
    writeFileSync(
      hook,
      `#!/bin/sh\necho try >> "${tries}"\necho "You are not allowed to delete protected branches." >&2\nexit 1\n`,
    );
    const [first, second] = [change, change].map((_, index) => {
      chmodSync(hook, 0o644);
      return small(at, `kept${index}`);
    }) as [BatchChange, BatchChange];
    chmodSync(hook, 0o755);
    const look = looking(at, [entry(first, at), entry(second, at)]);
    const tried = () =>
      existsSync(tries) ? readFileSync(tries, "utf8").trim().split("\n").length : 0;
    await look.look();
    expect(look.notes).toEqual([
      'meter: GitHub did not delete 2 branches of changes that merged in #14. The merge is not affected. It said: "You are not allowed to delete protected branches."',
    ]);
    expect(tried()).toBe(2);
    const daily: number[] = [];
    for (let hour = 1; hour <= (REFUSED_KEPT_MS + DAY) / HOUR; hour++) {
      const before = tried();
      look.clock.now = AT + hour * HOUR;
      await look.look();
      if (tried() > before) daily.push(hour / 24);
    }
    expect(daily).toEqual([1, 2, 3, 4, 5, 6]);
    expect(look.left()).toEqual([]);
    expect(look.notes).toHaveLength(1);
    expect(heads(at)).toEqual(expect.arrayContaining([first.branch, second.branch]));
  });

  it("goes at the next look when the connection dropped, with a log line and no feed line", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const turns of everyDrop(3)) {
      const at = host();
      const one = small(at, "dropped");
      dropCalls(at, turns);
      const origin = run(at.home, "remote", "get-url", "origin");
      const look = looking(at, [{ ...entry(one, at), origin }], { origin });
      warned.mockClear();
      await look.look();
      const went = !heads(at).includes(one.branch);
      expect(went).toBe(!turns.includes(0) && !turns.includes(1));
      if (!went) {
        expect(look.left()).toEqual([{ ...entry(one, at), origin }]);
        expect(look.failed.length + warned.mock.calls.length).toBe(1);
        dropCalls(at, []);
        look.clock.now += LEFTOVER_LOOK_MS;
        await look.look();
      }
      expect(heads(at)).not.toContain(one.branch);
      expect(look.left()).toEqual([]);
      expect(look.notes).toEqual([]);
    }
  });

  it("is read as gone when the host deleted it and its answer was lost", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const at = host();
    const one = small(at, "unheard");
    const hook = join(at.bare, "hooks", "post-receive");
    writeFileSync(hook, "#!/bin/sh\nkill -9 $PPID\n");
    chmodSync(hook, 0o755);
    const look = looking(at, [entry(one, at)]);
    await look.look();
    expect(heads(at)).not.toContain(one.branch);
    expect(look.left()).toEqual([]);
    expect(look.notes).toEqual([]);
    expect(warned).not.toHaveBeenCalled();
  });
});

/** GitHub with real git, where the batch's merge puts its version on the default branch. */
class MergingHost extends GitBatchHost {
  constructor(private readonly lives: Host) {
    super(lives);
  }
  override async putIn(merged: ForgeChange, headSha: string) {
    run(this.lives.bare, "update-ref", "refs/heads/main", headSha);
    Object.assign(this.batch as object, { state: "closed", merged: true, mergedSha: headSha });
    this.calls.push(`putIn ${merged.branch}`);
    return { sha: headSha };
  }
  /** The batch's own branch, which the host deletes at the merge. */
  override async deleteBranch(branch?: string) {
    run(this.lives.bare, "update-ref", "-d", `refs/heads/${branch}`);
  }
}

describe("a project's batches", () => {
  it("keep a merged change's branch while a request stacked on it joins its batch, and delete both once their tasks close", async () => {
    const at = host();
    run(at.home, "config", `url.${dirname(at.bare)}/.insteadOf`, `${dirname(ORIGIN)}/`);
    const clock = { now: AT };
    const db = freshDatabase();
    const repos = new RepoRegistry(db, at.home);
    seedProject(db, {
      id: REPO,
      name: "meter",
      path: at.home,
      origin: ORIGIN,
      delivery: "queue-pr",
    });
    const forge = new MergingHost(at);
    const closed = new Set<string>();
    const start = () =>
      new Batches({
        repos,
        forgeFor: () => forge,
        now: () => clock.now,
        approved: () => true,
        live: (taskId) => !closed.has(taskId),
        story: async ({ taskId }) => ({ region: `The story of ${taskId}.`, projectText: "" }),
        settle: () => {},
        sentBack: () => {},
        addressMoved: () => {},
        held: () => {},
        note: () => {},
        taskNote: () => {},
        rebuild: () => {},
        practice: true,
      });
    let batches = start();
    const saved = () => repos.get(REPO)?.batch?.landedBranches?.map(({ branch }) => branch);
    const pass = async () => {
      await batches.pass(REPO);
      await batches.fitted(REPO);
    };
    const merge = async (one: BatchChange) => {
      await batches.enqueue(REPO, one);
      // A pass may have formed its batch already, once the wait between batches was over.
      if (!repos.get(REPO)?.batch?.open)
        expect(await batches.control(REPO, { control: "start-now" })).toBeUndefined();
      await pass();
      const open = repos.get(REPO)?.batch?.open;
      expect(open?.members.map(({ taskId }) => taskId)).toEqual([one.taskId]);
      forge.report([{ name: "unit-tests", state: "success" }], "clean");
      for (let n = 0; n < 4 && repos.get(REPO)?.batch?.open; n++) {
        clock.now += 60_000;
        await pass();
      }
      expect(repos.get(REPO)?.batch?.open).toBeUndefined();
    };
    await batches.control(REPO, { control: "pause" });
    const parser = change(at, PARSER);
    const stacked: BatchChange = {
      ...change(at, {
        taskId: "task-zones",
        title: "feat(parser): name a date's zone",
        files: { "src/zones.ts": "export const zones = ['UTC'];\n" },
        from: parser.head,
        approvedAt: 2_000,
      }),
      base: parser.branch,
    };
    await merge(parser);
    expect(repos.get(REPO)?.batch).toMatchObject({
      receipts: [{ taskId: parser.taskId, head: parser.head }],
      landedBranches: [
        {
          taskId: parser.taskId,
          branch: parser.branch,
          head: parser.head,
          origin: ORIGIN,
          batch: 31,
        },
      ],
    });

    // Its task closes, the app starts again, and the request on top of it is approved meanwhile.
    closed.add(parser.taskId);
    batches = start();
    await batches.enqueue(REPO, stacked);
    clock.now += LEFTOVER_LOOK_MS;
    await pass();
    expect(heads(at)).toContain(parser.branch);
    await merge(stacked);
    // The second combine began from a record of its own, and the list came through it.
    expect(saved()).toEqual([parser.branch, stacked.branch]);

    clock.now += LEFTOVER_LOOK_MS;
    await pass();
    expect(heads(at)).not.toContain(parser.branch);
    expect(heads(at)).toContain(stacked.branch);
    closed.add(stacked.taskId);
    clock.now += LEFTOVER_LOOK_MS;
    await pass();
    expect(heads(at)).toEqual(["main"]);
    expect(saved()).toBeUndefined();
  });
});
