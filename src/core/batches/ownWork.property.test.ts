import { type BatchChange, type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { AT, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { recordedVersions, withBatchVersions } from "./branchVersions";
import { type Combined, type CombineInput, combine, LEFT_OUT_WORDS } from "./combine";
import { combined, enqueue, goesInBeside, merged, mergedWith, withdraw } from "./line";
import { ownWorkOf } from "./ownWork";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Intent: the ask for a change's own work to be worked out once, when its version is offered, and
// the plan's words on what must stay so (docs/forge.md, "A change's own work"):
// 1. A batch holds the default branch, each approved change's own work, and nothing else: nothing
//    of a change that was withdrawn, never offered or replaced by a newer version of its own.
// 2. A change whose branch holds only other work that goes in with it, or that merged, is offered
//    and goes in, unless that work moved on since.
// 3. A batch made from the records of the offers is the batch made by working each out again, as
//    for a change that was in line before the app kept any, save one whose batch version lost
//    another change since its offer: the record lets it in with its own work, a new reading does not.
// Each case is a seeded history of one project on real git: changes started on the default branch,
// on another change, on a version of the open or the waiting batch or on their own earlier version,
// that take in the default branch or a newer version, are offered, withdrawn, batched and merged.
// What a batch must hold is worked out from which versions it lists, never from git.

vi.setConfig({ testTimeout: 120_000 });

const SEED = 0x24881;
// Twelve in a row, then those of about 400 tried that alone showed a defect or a break of the rule.
const HISTORIES = [
  ...Array.from({ length: 12 }, (_, index) => SEED + index),
  ...[215169, 280740, 280748, 346242, 346253, 346271, 346276, 346333],
];
const STEPS = 16;
const NAMES = ["axis", "export", "legend", "title"] as const;
type Name = (typeof NAMES)[number];

/** A small seeded generator (mulberry32), so every run tries the same histories. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const LABELS = "src/labels.ts";
const plain = (name: Name) => `// ${name}`;
const says = (name: Name, version: number) => `// ${name}, version ${version}`;
/** The file only that version of a change has: its next version drops it. */
const partOf = (name: Name, version: number) => `src/${name}-${version}.ts`;
const nameOf = (taskId: string) => taskId.slice("task-".length) as Name;

type Offered = { name: Name; version: number; head: string; parent?: Offered };
type Files = Record<string, string>;

/** One file every change edits at a line of its own, so work left inside a file is seen too. */
const labels = (line: (name: Name) => string) =>
  `${NAMES.flatMap((name) => [line(name), "//", "//", "//"]).join("\n")}\n`;

/** What the project holds with exactly these versions of its changes in it. */
function holding(versions: ReadonlyMap<Name, number>): Files {
  return {
    [LABELS]: labels((name) => {
      const version = versions.get(name);
      return version === undefined ? plain(name) : says(name, version);
    }),
    ...Object.fromEntries(
      [...versions].map(([name, version]) => [partOf(name, version), `${says(name, version)}\n`]),
    ),
  };
}

class History {
  private readonly at: Host = host();
  private readonly next: () => number;
  private record: BatchRecord = EMPTY_BATCH_RECORD;
  private clock = AT;
  /** Every version offered, by its commit, refused ones too. */
  private readonly offered = new Map<string, Offered>();
  /** Every version of each change that merged, and the newest one the default branch holds. */
  private readonly landed = new Set<string>();
  private readonly onMain = new Map<Name, number>();
  private readonly landings = new Map<string, string>();
  private readonly told: string[] = [];
  readonly counts = { offers: 0, refused: 0, carried: 0, beside: 0, merges: 0 };

  constructor(seed: number) {
    this.next = random(seed);
    const { work } = this.at;
    run(work, "checkout", "--quiet", "-B", "main", "origin/main");
    run(work, "rm", "--quiet", "-r", "src");
    write(work, LABELS, labels(plain));
    this.commit("chore: add the labels");
    run(work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    this.fetch();
  }

  private fetch() {
    run(this.at.work, "fetch", "--quiet", "origin");
    run(this.at.home, "fetch", "--quiet", "origin");
  }

  private commit(words: string): string {
    const { work } = this.at;
    run(work, "add", "-A");
    run(work, "commit", "--quiet", "--allow-empty", "-m", words);
    return run(work, "rev-parse", "HEAD");
  }

  private pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.next() * from.length)] as T;
  }

  private chance(of: number): boolean {
    return this.next() < of;
  }

  private files(version: string): Files {
    const found: Files = {};
    for (const line of run(this.at.home, "grep", "--no-color", "^", version).split("\n")) {
      const [, path = "", text = ""] = /^([^:]+):(.*)$/.exec(line.slice(version.length + 1)) ?? [];
      found[path] = `${found[path] ?? ""}${text}\n`;
    }
    return found;
  }

  private why(words: string): string {
    return `${words}\n${this.told.join("\n")}`;
  }

  private merged = (taskId: string) =>
    this.record.receipts.find((entry) => entry.taskId === taskId)?.head;

  private versionsOf = (taskId: string | undefined) =>
    [...this.offered.values()]
      .filter(({ name }) => `task-${name}` === taskId)
      .map(({ head }) => head);

  /** The other changes' versions a branch holds, as the parts only they have say. */
  private others(head: string, name: Name): string[] {
    const paths = run(this.at.work, "ls-tree", "-r", "--name-only", head).split("\n");
    return [...this.offered.values()]
      .filter((each) => each.name !== name && paths.includes(partOf(each.name, each.version)))
      .map((each) => each.head);
  }

  /** A crewmate writes the next version of a change and offers it. */
  private async offer(): Promise<void> {
    const { work, home } = this.at;
    const name = this.pick(NAMES);
    const taskId = `task-${name}`;
    const own = this.versionsOf(taskId);
    const version = own.length + 1;
    const parents = [...this.offered.values()].filter(
      (each) => each.name !== name && this.versionsOf(`task-${each.name}`).at(-1) === each.head,
    );
    const batches = recordedVersions(this.record).map(({ head }) => head);
    const starts: { from: string; on: string; parent?: Offered }[] = [
      { from: "origin/main", on: "the default branch" },
      ...batches.map((from) => ({ from, on: "a batch version" })),
      ...batches.map((from) => ({ from, on: "a batch version" })),
      ...parents.map((parent) => ({
        from: parent.head,
        on: `${parent.name} ${parent.version}`,
        parent,
      })),
      // The task still names the change it was first built on.
      ...own.slice(-1).map((from) => {
        const under = this.offered.get(from)?.parent;
        return { from, on: "its last version", ...(under ? { parent: under } : {}) };
      }),
    ];
    const { from, on, parent } = this.pick(starts);
    run(work, "checkout", "--quiet", "-f", "-B", `fm/${taskId}`, from);
    // The author settles a clash with what they take in as it reads there.
    const takesIn = (other: string) => {
      run(work, "merge", "--quiet", "--no-edit", "-X", "theirs", other);
      return other;
    };
    const took: string[] = [];
    // A change that merged goes on from there.
    if (this.onMain.has(name) || this.chance(0.3)) took.push(takesIn("origin/main") && "main");
    if (batches.length && this.chance(0.35)) took.push(takesIn(this.pick(batches)) && "a batch");
    const now = run(work, "show", `HEAD:${LABELS}`).split("\n");
    write(
      work,
      LABELS,
      `${now.map((line) => (line.startsWith(plain(name)) ? says(name, version) : line)).join("\n")}\n`,
    );
    for (let before = 1; before < version; before += 1)
      run(work, "rm", "--quiet", "--ignore-unmatch", partOf(name, before));
    write(work, partOf(name, version), `${says(name, version)}\n`);
    const head = this.commit(`wip: ${name} ${version}`);
    run(work, "push", "--quiet", "--force", "origin", `HEAD:refs/heads/fm/${taskId}`);
    this.fetch();
    this.offered.set(head, { name, version, head, ...(parent ? { parent } : {}) });
    this.counts.offers += 1;

    const entry: BatchChange = {
      taskId,
      branch: `fm/${taskId}`,
      head,
      title: `feat(chart): ${name} ${version}`,
      body: "",
      at: this.clock,
      ...(parent ? { after: `task-${parent.name}` } : {}),
    };
    const { record } = this;
    const { work: recorded, untold } = await ownWorkOf({
      repoDir: home,
      taskId,
      head,
      main: "origin/main",
      versions: recordedVersions(record),
      ...(parent ? { parent: { taskId: `task-${parent.name}`, head: parent.head } } : {}),
      ...(parent ? { parentVersions: this.versionsOf(`task-${parent.name}`) } : {}),
      stands: (carried) => goesInBeside(record, taskId, carried, this.merged),
    });
    const words = `${name} ${version} on ${on}${took.length ? `, taking in ${took.join(" and ")}` : ""}`;
    this.told.push(`${words}: ${untold ? `refused, ${untold.why}` : "offered"}`);
    const waits = new Set(record.line.map((each) => each.head));
    const held = this.others(head, name).map((other) => this.offered.get(other)?.name);
    // One of which the branch holds a newer version too has moved on, whether it merged or not.
    const movedOn = (other: string) =>
      held.filter((each) => each === this.offered.get(other)?.name).length > 1;
    const goesIn = (other: string) =>
      (waits.has(other) || this.landed.has(other)) && !movedOn(other);
    if (untold) {
      this.counts.refused += 1;
      // A version replaces its change's last one, whether it may be offered or not.
      this.save(withdraw(record, taskId));
      // Its own earlier version, which a batch version's later lines cover, is no other work.
      if (untold.why === "earlier") return;
      expect(this.others(head, name).every(goesIn), this.why("refused for nothing")).toBe(false);
      return;
    }
    const ownParts = Array.from({ length: version }, (_, before) => partOf(name, before + 1));
    const edits = run(home, "diff", "--name-only", `${recorded.commit}^`, recorded.commit);
    for (const path of edits.split("\n"))
      expect([LABELS, ...ownParts], this.why("its own work edits its own files")).toContain(path);
    this.save(enqueue(record, { ...entry, work: recorded }));
  }

  private save(next: BatchRecord) {
    this.record = withBatchVersions(this.record, next, this.clock);
  }

  private input(changes: BatchChange[]): CombineInput {
    return {
      repoDir: this.at.home,
      defaultBranch: "main",
      changes,
      at: this.clock,
      merged: this.merged,
      mergedWith: (taskId) => mergedWith(this.record, taskId),
      mergedBase: (change) => ({
        versions: this.versionsOf(change.after),
        landed: this.landings.get(this.merged(change.after ?? "") ?? ""),
      }),
      parentVersions: (change) => this.versionsOf(change.after),
      versions: recordedVersions(this.record),
    };
  }

  private holdsOnlyItsOwn(result: Combined): void {
    const { line } = this.record;
    const went = result.members.map((member) => this.offered.get(member.head) as Offered);
    const versions = new Map([
      ...this.onMain,
      ...went.map(({ name, version }) => [name, version] as const),
    ]);
    expect(this.files(result.head), this.why("a batch holds only what it lists")).toEqual(
      holding(versions),
    );
    expect(
      went.map(({ head }) => head),
      this.why("a batch lists only approved versions"),
    ).toEqual(
      line.map(({ head }) => head).filter((head) => went.some((each) => each.head === head)),
    );
    const ahead = new Set(went.map(({ head }) => head));
    // One of which a newer version goes ahead has moved on, whether the older one merged or not.
    const movedOn = (other: string) => {
      const { name } = this.offered.get(other) as Offered;
      return went.some((each) => each.name === name && each.head !== other);
    };
    for (const { change } of result.leftOut) {
      const under = this.others(change.head, nameOf(change.taskId));
      const stands = under.every(
        (other) => (ahead.has(other) || this.landed.has(other)) && !movedOn(other),
      );
      expect(stands, this.why(`${change.taskId} is left out for nothing`)).toBe(false);
    }
  }

  /** The line's changes combined, each rule checked on what comes out. */
  private async batch(): Promise<Combined | undefined> {
    const { line } = this.record;
    if (!line.length) return undefined;
    this.clock += 60_000;
    const result = await combine(this.input(line));
    const went = result.members.map((member) => this.offered.get(member.head) as Offered);
    this.told.push(
      `batch: ${went.map(({ name, version }) => `${name} ${version}`).join(", ") || "nothing"}` +
        result.leftOut
          .map(({ change, reason }) => `; without ${nameOf(change.taskId)}: ${reason}`)
          .join(""),
    );
    this.holdsOnlyItsOwn(result);
    // A line from before the record is read afresh, and holds the same. Only where a batch version
    // under a change lost one of its changes since the offer does it leave that change out as well.
    const again = await combine(this.input(line.map(({ work: _work, ...change }) => change)));
    this.holdsOnlyItsOwn(again);
    const departed = recordedVersions(this.record).map(({ head }) =>
      LEFT_OUT_WORDS.departedWork(head),
    );
    const out = new Set(result.leftOut.map(({ change }) => change.head));
    const since = again.leftOut.filter(
      ({ change, reason }) => !out.has(change.head) && departed.includes(reason),
    );
    if (!since.length)
      expect(run(this.at.home, "rev-parse", `${again.head}^{tree}`), this.why("read again")).toBe(
        run(this.at.home, "rev-parse", `${result.head}^{tree}`),
      );
    this.counts.carried += went.length;
    this.counts.beside += went.filter(({ head, name }) => this.others(head, name).length).length;
    return result;
  }

  /** The waiting batch is made at home and its version shown, which a crewmate may start on. */
  private async practice(): Promise<void> {
    const result = await this.batch();
    if (!result?.members.length) return;
    const members = result.members.map(({ taskId, head }) => ({ taskId, head }));
    run(this.at.work, "fetch", "--quiet", this.at.home, result.head);
    const shown = { head: result.head, at: this.clock, members };
    this.save({
      ...this.record,
      shownVersions: [...(this.record.shownVersions ?? []), shown],
    });
  }

  /** A batch goes up and merges, as commits of its own or with the batch's own kept. */
  private async merge(): Promise<void> {
    const result = await this.batch();
    if (!result?.members.length) return;
    const { work, home } = this.at;
    const branch = `infinitary-batch/${this.counts.merges}`;
    this.save(combined(this.record, result, { branch, at: this.clock }));
    run(work, "fetch", "--quiet", home, result.head);
    const kept = this.chance(0.3);
    run(work, "checkout", "--quiet", "-f", "-B", "main", kept ? result.head : "origin/main");
    if (!kept) {
      run(work, "read-tree", "-u", "--reset", result.head);
      this.commit("feat: land the batch");
    }
    run(work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    const landing = run(work, "rev-parse", "HEAD");
    this.fetch();
    const { open } = this.record;
    if (!open) throw new Error("No batch to merge");
    this.save({ ...this.record, open: { ...open, number: this.counts.merges + 1 } });
    const at = new Map(result.members.map(({ taskId }) => [taskId, landing]));
    this.save(merged(this.record, at, this.clock));
    for (const { head } of result.members) {
      const { name, version } = this.offered.get(head) as Offered;
      this.onMain.set(name, version);
      this.landed.add(head);
      this.landings.set(head, landing);
    }
    this.told.push(kept ? "merged with its commits" : "merged");
    this.counts.merges += 1;
  }

  private leave(): void {
    if (!this.record.line.length) return;
    const { taskId } = this.pick(this.record.line);
    this.save(withdraw(this.record, taskId));
    this.told.push(`${nameOf(taskId)} withdrawn`);
  }

  async run(): Promise<void> {
    for (let step = 0; step < STEPS; step += 1) {
      this.clock += 1_000;
      const at = this.next();
      if (step < 2 || at < 0.55) await this.offer();
      else if (at < 0.7) await this.practice();
      else if (at < 0.85) this.leave();
      else await this.merge();
    }
    await this.batch();
  }
}

const total = { offers: 0, refused: 0, carried: 0, beside: 0, merges: 0 };

describe("a batch holds each approved change's own work and nothing else", () => {
  it.each(HISTORIES)("history %i", async (seed) => {
    const history = new History(seed);
    await history.run();
    for (const key of Object.keys(total) as (keyof typeof total)[])
      total[key] += history.counts[key];
  });

  // Without these a run could pass with every change started on the default branch.
  it("tried changes that hold others' work, refusals and merges", () => {
    for (const [what, times] of Object.entries(total))
      expect(times, `${what} of ${JSON.stringify(total)}`).toBeGreaterThan(0);
  });
});
