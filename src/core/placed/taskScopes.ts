import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProgramOutcome } from "@shared/leftoverPrograms";
import { cutText } from "@shared/textCut";
import { HOLDER_GRACE_MS, type HolderOptions, ownFamily } from "./folderHolders";
import { procWrittenFiles } from "./openFiles";
import { linuxProcess, type ProcessReading, readProcessPass } from "./processResources";
import { isRuntime, mayBeShared, reachesMachine } from "./sharedRuntimes";
import { prefixesOf, under } from "./workingFolders";

/**
 * On Linux, the end of what a closed task left in its own systemd slice
 * (`crewGroups.ts`; docs/leftover-programs.md, "Programs left in its
 * group"). A program stays in the slice it started in whatever its parent,
 * session or folder, so this reaches one that works outside the task's
 * folders. Programs are chosen one by one, never by scope: a Claude session
 * keeps every command it ran in one scope, a shared machine among them.
 */

/** The task keeper's name as Linux cuts it (scripts/task-keeper.c): a stop signal to it ends every leftover, spared ones too. */
const KEEPER = "infinitary-keep";
const KILL_WAIT_MS = 2000;
const POLL_MS = 100;
const SURVIVED = "survived";

/** What the sweep reads and signals; the bounded check gives a system of its own. */
export type SliceHost = {
  /** The programs in a slice and every group under it, or null when they could not be read. */
  members(slice: string): Promise<number[] | null>;
  table(): Promise<{ rows: ProcessReading[]; names: ReadonlyMap<number, string> } | null>;
  /** The files a program has open for writing. */
  written(pid: number): Promise<string[]>;
  /** The birth of the program that has the number now. */
  birth(pid: number): Promise<string | undefined>;
  /** Whether the system took the signal. */
  signal(pid: number, name: NodeJS.Signals): boolean;
  now(): number;
  wait(ms: number): Promise<void>;
};

/** A group removed between two reads answers one of these, and holds no program. */
const GONE = new Set(["ENOENT", "ENODEV"]);

async function sliceMembers(folder: string): Promise<number[] | null> {
  try {
    const own = await readFile(join(folder, "cgroup.procs"), "utf8");
    const pids = own.split("\n").filter(Boolean).map(Number);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const below = await sliceMembers(join(folder, entry.name));
      if (!below) return null;
      pids.push(...below);
    }
    // A program in another process namespace reads as 0, which no signal may name.
    return pids.filter((pid) => pid > 1);
  } catch (error) {
    return GONE.has((error as NodeJS.ErrnoException).code ?? "") ? [] : null;
  }
}

export const linuxSlices: SliceHost = {
  members: sliceMembers,
  table: async () => {
    const { rows, names } = await readProcessPass();
    return rows && names ? { rows, names } : null;
  },
  written: procWrittenFiles,
  birth: async (pid) => {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      return linuxProcess(pid, stat, "0 0", 1, undefined, undefined)?.started;
    } catch {
      return undefined;
    }
  },
  signal: (pid, name) => {
    try {
      return process.kill(pid, name);
    } catch {
      return false;
    }
  },
  now: () => performance.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

type Leftover = { row: ProcessReading; name: string };
/** One look at the slices: what should end, and whether it saw every program in them. */
type Look = { left: Map<string, Leftover>; complete: boolean };

const key = (row: ProcessReading) => `${row.pid} ${row.started}`;

/**
 * Ends what is left in the slices, all of it at once: an end request,
 * repeated for programs that appear meanwhile, then a kill after the grace
 * period. `unread` says a reading failed or never settled, or the task's own
 * programs never ended, so something may still run that the outcomes do not
 * name.
 */
export async function endSlicePrograms(
  slices: readonly string[],
  /** The task's folders, which tell a machine of its own from a shared one (`mayBeShared`). */
  folders: readonly string[],
  options: Pick<HolderOptions, "appPid" | "ownedElsewhere"> & {
    graceMs?: number;
    /**
     * Whether what the app ran for the closed task has ended. What a program
     * of the app's left running stands below it until it ends, and so reads
     * as the app's own: the first look waits for this.
     */
    ownEnded?: Promise<boolean>;
  } = {},
  host: SliceHost = linuxSlices,
): Promise<{ programs: ProgramOutcome[]; unread: boolean }> {
  const prefixes = await prefixesOf(folders);
  const ownEnded = (await options.ownEnded) ?? true;

  const members = async (): Promise<Set<number> | null> => {
    const all = new Set<number>();
    for (const slice of slices) {
      const pids = await host.members(slice);
      if (!pids) return null;
      for (const pid of pids) all.add(pid);
    }
    return all;
  };

  /** What no close may end, and what stands below it: see "What stays" in the page. */
  const spared = async (
    present: readonly ProcessReading[],
    names: ReadonlyMap<number, string>,
    byPid: ReadonlyMap<number, ProcessReading>,
  ): Promise<(row: ProcessReading) => boolean> => {
    const roots = new Set<number>();
    const groups = new Set<number>();
    const running = [...names.values()];
    for (const row of present) {
      const name = names.get(row.pid);
      if (name === undefined || reachesMachine(name, running) || options.ownedElsewhere?.(row))
        roots.add(row.pid);
      else if (isRuntime(name)) {
        const files = await host.written(row.pid);
        const inside = files.filter((file) => under(file, prefixes)).length;
        if (!mayBeShared(name, { inside: inside > 0, outside: inside < files.length })) continue;
        roots.add(row.pid);
        groups.add(row.group);
      }
    }
    return (row) => {
      if (groups.has(row.group)) return true;
      const passed = new Set<number>();
      let at: ProcessReading | undefined = row;
      while (at && !passed.has(at.pid)) {
        if (roots.has(at.pid)) return true;
        passed.add(at.pid);
        at = byPid.get(at.parent);
      }
      return false;
    };
  };

  const look = async (): Promise<Look | null> => {
    // The table comes before the members: a program that started after the
    // table was read then shows as a member with no row, and is looked for
    // again. The other way round, one whose starter just ended is never seen.
    const table = await host.table();
    const inside = await members();
    if (!table || !inside) return null;
    const byPid = new Map(table.rows.map((row) => [row.pid, row]));
    const present: ProcessReading[] = [];
    let complete = true;
    for (const pid of inside) {
      const row = byPid.get(pid);
      // One listed as exited counts: the kernel names it here only while other threads of it run.
      if (row && (await host.birth(pid)) === row.started) present.push(row);
      else complete = false;
    }
    const family = ownFamily(table.rows, options.appPid ?? process.pid, true);
    const stays = await spared(present, table.names, byPid);
    const left = new Map<string, Leftover>();
    for (const row of present) {
      const name = table.names.get(row.pid) ?? "";
      if (name !== KEEPER && !family.has(row.pid) && !stays(row)) left.set(key(row), { row, name });
    }
    return { left, complete };
  };

  let last: Look = { left: new Map(), complete: false };
  let settled = false;
  const outcomes = new Map<string, Leftover & { outcome: ProgramOutcome["outcome"] }>();

  const drain = async (signal: NodeJS.Signals, ms: number, outcome: "ended" | "killed") => {
    const until = host.now() + ms;
    const sent = new Set<string>();
    for (;;) {
      const seen = await look();
      if (seen) last = seen;
      settled = seen?.complete === true && seen.left.size === 0;
      if (settled || host.now() >= until) return;
      const inside = seen && (await members());
      if (inside)
        for (const [id, leftover] of seen.left) {
          const { pid, started } = leftover.row;
          if (sent.has(id) || !inside.has(pid) || (await host.birth(pid)) !== started) continue;
          // Await nothing between the birth and the signal: a number can pass to another program at any await.
          if (!host.signal(pid, signal)) continue;
          sent.add(id);
          outcomes.set(id, { ...leftover, outcome });
        }
      await host.wait(POLL_MS);
    }
  };

  const first = await members();
  if (first?.size === 0) return { programs: [], unread: false };
  await drain("SIGTERM", options.graceMs ?? HOLDER_GRACE_MS, "ended");
  if (!settled) await drain("SIGKILL", KILL_WAIT_MS, "killed");
  // One the last good look still saw was never proven ended.
  if (!settled)
    for (const [id, leftover] of last.left) outcomes.set(id, { ...leftover, outcome: SURVIVED });
  return {
    programs: folded([...outcomes.values()]),
    unread: !ownEnded || (!settled && last.left.size === 0),
  };
}

/** Programs of one name that went the same way are one entry; a survivor stays its own, with the birth a later look needs. */
function folded(
  all: readonly (Leftover & { outcome: ProgramOutcome["outcome"] })[],
): ProgramOutcome[] {
  const entries = new Map<string, ProgramOutcome & { count: number }>();
  for (const { row, name, outcome } of all) {
    const id = outcome === SURVIVED ? key(row) : `${outcome} ${name}`;
    const same = entries.get(id);
    if (same) same.count += 1;
    else
      entries.set(id, {
        pid: row.pid,
        name: cutText(name, 64),
        outcome,
        ...(outcome === SURVIVED ? { started: row.started } : {}),
        count: 1,
      });
  }
  return [...entries.values()];
}
