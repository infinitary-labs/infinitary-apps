import { describe, expect, it } from "vitest";
import type { ProcessReading } from "./processResources";
import { endSlicePrograms, type SliceHost } from "./taskScopes";

/**
 * Issue #3422: a closed task's programs outlive it on Linux when they work
 * outside its folders. The two rules (docs/leftover-programs.md, "Programs
 * left in its group"):
 *
 * 1. A close sends an end signal only to a program that is in the closed
 *    task's own group at that moment; it never signals Infinitary or what it
 *    runs, another open task's run, a shared machine or what that machine
 *    started, or a task keeper.
 * 2. When a close reports nothing is left, no program that should end is
 *    still in the group.
 *
 * Bounded check: every three programs of the kinds below, each with every
 * change below, through the real `endSlicePrograms` on a system the test
 * plays, the task's session still exiting as the close begins among them,
 * whether it ends in time or not. The changes happen together, before each of
 * the close's first readings and during its first wait. Not reached: a program that leaves the
 * group after a round's reading of it and before its own signal later in that
 * round, since only its birth is read again there, and a change in the instant
 * between that birth and the signal, which no reading can see.
 */

const APP = 100;
const SESSION = 102;
const LAB_FOLDER = "/lab/task";
const DISK_OUTSIDE = "/home/someone/vms/disk.img";

type Kind = {
  name?: string;
  /** Worked out from rule 1, apart from the code: whether a close must leave it, and all below it, alone. */
  stays?: "it" | "all below";
  /** Its process group is spared with it: while it runs, or for good where another task declared the group. */
  group?: "while it runs" | "declared";
  parent?: number;
  writes?: string[];
  /** The least signal that ends it; none ends one the system cannot stop. */
  endsOn?: "SIGTERM" | "SIGKILL" | "none";
  /** What the task's session left, which stands below the session, and so below the app, until that ends. */
  session?: "ends in time" | "does not";
  /** Its first thread ended while others run: the table lists it as exited, and it is still in the group. */
  exited?: true;
};

const KINDS = {
  leftover: { name: "sleep" },
  "deaf leftover": { name: "bash", endsOn: "SIGKILL" },
  "leftover nothing ends": { name: "dd", endsOn: "none" },
  "leftover whose first thread ended": { name: "java", exited: true },
  "what the exiting session left": { name: "npm", session: "ends in time" },
  "what a session that does not end left": { name: "npm", session: "does not" },
  "the task's own machine": { name: "qemu-system-x86", writes: [`${LAB_FOLDER}/disk.img`] },
  "a shared machine": {
    name: "qemu-system-x86",
    writes: [DISK_OUTSIDE],
    stays: "all below",
    group: "while it runs",
  },
  "a shared machine's connection": { name: "ssh", stays: "all below" },
  "another open task's run": { name: "node", stays: "all below", group: "declared" },
  "Infinitary's own program": { name: "git", parent: APP, stays: "all below" },
  "a task keeper": { name: "infinitary-keep", stays: "it" },
  "a program with no readable name": { stays: "all below" },
} satisfies Record<string, Kind>;
type KindName = keyof typeof KINDS;
const kindNames = Object.keys(KINDS) as KindName[];

const CHANGES = [
  "nothing",
  "ends",
  "starts another",
  "starts another and ends",
  "leaves one in its process group",
  "ends, and its number goes to a program elsewhere",
  "ends, and its number goes to one Infinitary runs in the group",
  "moves to a group of its own",
] as const;
type Change = (typeof CHANGES)[number];

/**
 * Before the table, the group's members or their second reading, or during
 * the first wait. A change before reading 0, whether the group is empty,
 * is only another start.
 */
const MOMENTS = [1, 2, 3, "waiting"] as const;
type Moment = (typeof MOMENTS)[number];

type Program = { row: ProcessReading; kind: Kind; name: string | undefined; inside: boolean };

const GRACE_MS = 300;
const RANK = { SIGTERM: 0, SIGKILL: 1, none: 2 } as const;

class System {
  private readonly programs = new Map<number, Program>();
  private births = 0;
  private numbers = 1000;
  private clock = 0;
  private reads = 0;
  private changed = false;
  private inGroup = new Set<Program>();
  /** As of the close's last readings of the table and of the group. */
  private stayed = { atTable: new Set<Program>(), inGroup: new Set<Program>() };
  private readonly declared = new Set<number>();
  readonly wrong: string[] = [];

  constructor(
    kinds: readonly KindName[],
    private readonly changes: readonly Change[],
    private readonly moment: Moment,
  ) {
    this.start({ name: "infinitary" }, { pid: APP, parent: 1, inside: false });
    this.start({ name: "limactl" }, { pid: 101, parent: 1, inside: false });
    const sessions = kinds.map((name) => (KINDS[name] as Kind).session);
    if (sessions.some(Boolean)) {
      const session: Kind = { name: "claude", stays: "all below" };
      this.session = this.start(session, { pid: SESSION, parent: APP });
    }
    this.sessionEnds = !sessions.includes("does not");
    this.first = kinds.map((name) => {
      const kind: Kind = KINDS[name];
      return this.start(kind, { parent: kind.session ? SESSION : (kind.parent ?? 1) });
    });
  }
  private readonly session: Program | undefined;
  private readonly sessionEnds: boolean;
  private readonly first: Program[];

  private start(
    kind: Kind,
    at: { pid?: number; parent: number; group?: number; inside?: boolean },
  ): Program {
    const pid = at.pid ?? this.numbers++;
    const started = `linux:${++this.births}`;
    const row = {
      pid,
      parent: at.parent,
      group: at.group ?? pid,
      started,
      residentBytes: 0,
      ...(kind.exited ? { exited: true } : {}),
    };
    const program = { row, kind, name: kind.name, inside: at.inside ?? true };
    this.programs.set(pid, program);
    if (kind.group === "declared") this.declared.add(row.group);
    return program;
  }

  private end(program: Program): void {
    this.programs.delete(program.row.pid);
    for (const other of this.programs.values())
      if (other.row.parent === program.row.pid) other.row = { ...other.row, parent: 1 };
  }

  /** What rule 1 says of a program now: it, its process group's machine or one above it stays. */
  private mustStay(program: Program): boolean {
    if (program.kind.stays || this.declared.has(program.row.group)) return true;
    for (const other of this.programs.values())
      if (other.kind.group && other.row.group === program.row.group) return true;
    let above = this.programs.get(program.row.parent);
    while (above) {
      if (above.kind.stays === "all below") return true;
      above = this.programs.get(above.row.parent);
    }
    return false;
  }

  private staying(): Set<Program> {
    return new Set([...this.programs.values()].filter((program) => this.mustStay(program)));
  }

  private change(): void {
    if (this.changed) return;
    this.changed = true;
    this.first.forEach((program, at) => {
      const change = this.changes[at];
      const { pid, group } = program.row;
      if (change === "nothing" || this.programs.get(pid) !== program) return;
      if (change?.startsWith("starts another")) this.start(KINDS.leftover, { parent: pid });
      if (change === "leaves one in its process group")
        this.start(KINDS.leftover, { parent: 1, group });
      if (change?.includes("ends")) this.end(program);
      if (change?.endsWith("to a program elsewhere"))
        this.start(KINDS.leftover, { pid, parent: 1, inside: false });
      if (change?.endsWith("Infinitary runs in the group"))
        this.start(KINDS["Infinitary's own program"], { pid, parent: APP });
      if (change === "moves to a group of its own") program.inside = false;
    });
  }

  private reading(): void {
    if (this.reads++ === this.moment) this.change();
  }

  readonly host: SliceHost = {
    members: async () => {
      this.reading();
      this.inGroup = new Set([...this.programs.values()].filter((program) => program.inside));
      this.stayed.inGroup = this.staying();
      return [...this.inGroup].map((program) => program.row.pid);
    },
    table: async () => {
      this.reading();
      const all = [...this.programs.values()];
      this.stayed.atTable = this.staying();
      const names = all.flatMap(({ row, name }) => (name ? [[row.pid, name] as const] : []));
      return { rows: all.map((program) => program.row), names: new Map(names) };
    },
    written: async (pid) => this.programs.get(pid)?.kind.writes ?? [],
    birth: async (pid) => this.programs.get(pid)?.row.started,
    signal: (pid, signal) => {
      const program = this.programs.get(pid);
      if (!program) return false;
      if (!program.inside) this.wrong.push(`signalled ${program.name} outside the group`);
      if (this.mustStay(program)) this.wrong.push(`signalled ${program.name}, which stays`);
      if (RANK[signal as "SIGTERM"] >= RANK[program.kind.endsOn ?? "SIGTERM"]) this.end(program);
      return true;
    },
    now: () => this.clock,
    wait: async (ms) => {
      if (this.moment === "waiting") this.change();
      this.clock += ms;
    },
  };

  /**
   * The app's own word on the session, once it ended or its time is up. That
   * comes after everything a close does without waiting for it.
   */
  private async sessionEnded(): Promise<boolean> {
    if (!this.session) return true;
    await new Promise((resolve) => setImmediate(resolve));
    if (this.sessionEnds) this.end(this.session);
    return this.sessionEnds;
  }

  async close(): Promise<string[]> {
    const ownEnded = this.sessionEnded();
    const { programs, unread } = await endSlicePrograms(
      ["/the/slice"],
      [LAB_FOLDER],
      {
        appPid: APP,
        graceMs: GRACE_MS,
        ownedElsewhere: (row) => this.declared.has(row.group),
        ownEnded,
      },
      this.host,
    );
    const survivors = programs.filter((program) => program.outcome === "survived");
    // One that stayed at either reading is not the close's to end: what kept it may have ended since.
    const left = [...this.inGroup].filter(
      (program) =>
        this.programs.get(program.row.pid) === program &&
        !this.stayed.atTable.has(program) &&
        !this.stayed.inGroup.has(program),
    );
    const named = new Set(survivors.map((program) => program.started));
    if (!unread)
      for (const { row, name } of left)
        if (!named.has(row.started)) this.wrong.push(`left ${name} and never said so`);
    for (const { row, name, kind } of left)
      if (kind.endsOn !== "none") this.wrong.push(`never ended ${name} ${row.pid}`);
    // The session ends sooner or later, and what it left then hides behind nothing.
    if (this.session && this.programs.has(SESSION)) {
      await ownEnded;
      this.end(this.session);
    }
    if (!unread)
      for (const program of this.first)
        if (
          program.kind.session &&
          program.inside &&
          this.programs.get(program.row.pid) === program &&
          !this.mustStay(program) &&
          !named.has(program.row.started)
        )
          this.wrong.push(`left ${program.name} of the session and never said so`);
    return this.wrong;
  }
}

/** Every pair of kinds, whose order changes nothing; each takes every third kind from its second on. */
const PAIRS = kindNames.flatMap((a, at) => kindNames.slice(at).map((b) => [a, b] as const));
const WAYS = CHANGES.flatMap((a) => CHANGES.flatMap((b) => CHANGES.map((c) => [a, b, c] as const)));

describe("the close of a task's own group", () => {
  it.each(PAIRS)(
    "signals only what may end and names what it leaves: %s, %s and any third",
    async (a, b) => {
      const wrong: string[] = [];
      for (const third of kindNames.slice(kindNames.indexOf(b)))
        for (const changes of WAYS)
          for (const moment of MOMENTS)
            for (const what of await new System([a, b, third], changes, moment).close())
              wrong.push(`${third} | ${changes} | ${moment}: ${what}`);
      expect(wrong.slice(0, 10)).toEqual([]);
    },
  );
});
