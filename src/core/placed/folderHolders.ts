import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { ProgramOutcome } from "@shared/leftoverPrograms";
import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import { cutText } from "@shared/textCut";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { inCrewShell } from "./loopbackCaller";
import { procOpenFiles, procPids, procWrittenFiles, readLsof } from "./openFiles";
import {
  descendsFrom,
  type ProcessReading,
  readProcesses,
  readProcessPass,
} from "./processResources";
import { isRuntime, mayBeShared, type Writes } from "./sharedRuntimes";
import type { ShellGroup } from "./shellGroups";
import { programName, readWindowsPlaces } from "./windowsProcesses";
import { prefixesOf, under } from "./workingFolders";

const exec = promisify(execFile);

/**
 * The programs still holding a closed task's folders, and their end
 * (docs/leftover-programs.md, "Programs holding its folders"). A holder has a file
 * open under one of the folders or works in one; on Windows it works in one
 * or runs a program file from one. Only the names under those folders, and
 * a program file's own name, are kept from what the system lists; no other
 * path, argument or environment of any program is read into the app.
 */

/** One program holding a folder: its number, its birth as the system lists it, and its name. */
export type FolderHolder = {
  pid: number;
  started: string;
  name: string;
  /** A virtual machine or container runtime other work may share (`mayBeShared`): no close ends it. */
  shared?: true;
};

/** A holder as its files name it, before the process table gives its birth. */
type NamedHolder = { name: string; shared: boolean };

/**
 * Why no holder list came back: a system the app cannot read them on, or a
 * failed read, with which reading failed and why (`lsof timed out at its
 * 20000 ms limit`).
 */
export type HoldersReading =
  | { status: "checked"; holders: FolderHolder[] }
  | { status: "unsupported" }
  | { status: "unreadable"; why: string };

/** A reading's result, or which reading failed and why. */
type Read<T> = T | { failed: string };

/** The grace period between the end request and the kill. */
export const HOLDER_GRACE_MS = 5000;
/** How long a kill gets to take effect before the program counts as surviving. */
const KILL_WAIT_MS = 2000;
const POLL_MS = 100;
/** A Mac's birth stamp counts whole seconds. */
const BIRTH_PRECISION_MS = 1000;

/** What lsof lists of one program against the folders: its name, whether it holds one, and where it writes. */
type LsofProgram = { name: string; holds: boolean; writes: Writes };

/**
 * The programs lsof lists on a Mac (`-F pcfatn`: process, command, file,
 * access, type, name), each with whether a name it holds is under the
 * folders, the working folder being one of the names. A file or disk open
 * for writing (`w`, or `u` for both) tells whose machine a runtime is.
 */
function lsofPrograms(
  text: string,
  prefixes: readonly string[],
  excluded: readonly string[],
): Map<number, LsofProgram> {
  const programs = new Map<number, LsofProgram>();
  let program: LsofProgram | undefined;
  let access = "";
  let type = "";
  for (const line of text.split("\n")) {
    const field = line[0];
    const value = line.slice(1);
    if (field === "p") {
      program = { name: "", holds: false, writes: { inside: false, outside: false } };
      const pid = Number(value);
      if (pid > 0) programs.set(pid, program);
    } else if (!program) continue;
    else if (field === "c") program.name = value;
    else if (field === "f") {
      access = "";
      type = "";
    } else if (field === "a") access = value;
    else if (field === "t") type = value;
    else if (field === "n") {
      const inside = under(value, prefixes);
      if (inside && !under(value, excluded)) program.holds = true;
      if ((access === "w" || access === "u") && (type === "REG" || type === "BLK"))
        program.writes[inside ? "inside" : "outside"] = true;
    }
  }
  return programs;
}

/** The programs lsof lists as holding one of the folders, each by its name and whether it may be shared. */
export function holdersFromLsof(
  text: string,
  prefixes: readonly string[],
  excluded: readonly string[] = [],
): Map<number, NamedHolder> {
  const holders = new Map<number, NamedHolder>();
  for (const [pid, { name, holds, writes }] of lsofPrograms(text, prefixes, excluded))
    if (holds) holders.set(pid, { name, shared: mayBeShared(name, writes) });
  return holders;
}

async function lsofHolders(
  prefixes: readonly string[],
  excluded: readonly string[],
): Promise<Read<Map<number, NamedHolder>>> {
  // i18n-exempt: a reading's cause, printed only by this repository's test runs
  let why = "lsof failed";
  const listed = await readLsof(["-F", "pcfatn"], {
    timeoutMs: RESOURCE_READ_TIMEOUT_MS * 4,
    maxBuffer: 256 * 1024 * 1024,
    failed: (cause) => {
      // i18n-exempt: a reading's cause, printed only by this repository's test runs
      why = `lsof ${cause}`;
    },
  });
  return listed === null ? { failed: why } : holdersFromLsof(listed, prefixes, excluded);
}

/** Each of this user's programs' working folder and open files, read from /proc on Linux. */
async function procHolders(
  prefixes: readonly string[],
  excluded: readonly string[],
): Promise<Read<Map<number, NamedHolder>>> {
  const pids = await procPids();
  // i18n-exempt: a reading's cause, printed only by this repository's test runs
  if (!pids) return { failed: "/proc could not be listed" };
  const holders = new Map<number, NamedHolder>();
  for (const pid of pids) {
    const names: string[] = [];
    const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
    if (cwd) names.push(cwd);
    names.push(...(await procOpenFiles(pid)));
    const held = names.map((name) => name.replace(/ \(deleted\)$/, ""));
    if (!held.some((name) => under(name, prefixes) && !under(name, excluded))) continue;
    const name = (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim();
    const writes = isRuntime(name) ? await procWrites(pid, prefixes) : NO_WRITES;
    holders.set(pid, { name, shared: mayBeShared(name, writes) });
  }
  return holders;
}

const NO_WRITES: Writes = { inside: false, outside: false };

/** Where a program on Linux has files open for writing, against the folders. */
async function procWrites(pid: number, prefixes: readonly string[]): Promise<Writes> {
  const written = await procWrittenFiles(pid);
  const inside = written.filter((file) => under(file, prefixes)).length;
  return { inside: inside > 0, outside: inside < written.length };
}

/**
 * Each of this account's programs that works in one of the folders or runs
 * a program file from one, on Windows, which keeps such a folder from being
 * removed. A file a program holds open there without either is not read, so
 * only a program file kept in the folders shows a runtime to be the task's own.
 */
function windowsHolders(
  pids: readonly number[],
  prefixes: readonly string[],
  excluded: readonly string[],
): Read<Map<number, NamedHolder>> {
  const places = readWindowsPlaces(pids, { image: true });
  // i18n-exempt: a reading's cause, printed only by this repository's test runs
  if (!places) return { failed: "the programs' folders could not be read" };
  const holders = new Map<number, NamedHolder>();
  for (const [pid, { folder, image }] of places) {
    const held = [folder, image].filter((name): name is string => name !== undefined);
    if (held.some((name) => under(name, prefixes) && !under(name, excluded)))
      holders.set(pid, {
        name: image ? programName(image) : "",
        shared:
          image !== undefined &&
          mayBeShared(programName(image), { inside: under(image, prefixes), outside: false }),
      });
  }
  return holders;
}

/** The app's own process, its ancestors and every program it started: never a leftover. */
function ownFamily(
  rows: readonly ProcessReading[],
  appPid: number,
  protectDescendants: boolean,
): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const family = new Set<number>([appPid]);
  for (let row = byPid.get(appPid); row && !family.has(row.parent); row = byPid.get(row.parent))
    family.add(row.parent);
  if (!protectDescendants) return family;
  for (const row of rows) if (descendsFrom(row.pid, appPid, byPid)) family.add(row.pid);
  return family;
}

export type HolderOptions = {
  /** Test runners end their descendants too, once their workers have finished. Defaults to true. */
  protectDescendants?: boolean;
  /** Folders still owned by the caller, such as a runner's browser awaiting its own teardown. */
  excludeFolders?: readonly string[];
  /** The app's own process number; its family is never a leftover. */
  appPid?: number;
  /** A program another live task owns (its group, by process group): never this task's leftover. */
  ownedElsewhere?: (row: ProcessReading) => boolean;
  /**
   * When the task started, in ms since the epoch: a program already running
   * before it, such as a terminal opened in the folder, is not its leftover.
   */
  startedAt?: number;
};

/**
 * The programs holding any of the folders that belong to no live task: not
 * the app or anything it started, and not a group another task declared. A
 * machine other work may share is listed and marked, since the folder is in
 * use while it holds it; the caller that ends holders leaves it alone.
 */
export async function findFolderHolders(
  folders: readonly string[],
  options: HolderOptions = {},
): Promise<HoldersReading> {
  const platform = hostPlatform();
  if (platform !== "darwin" && platform !== "linux" && platform !== "win32")
    return { status: "unsupported" };
  const prefixes = await prefixesOf(folders);
  if (prefixes.length === 0) return { status: "checked", holders: [] };
  const excluded = await prefixesOf(options.excludeFolders ?? []);
  // Windows names a holder from the table it lists, so it reads the table first.
  const listed = platform === "win32" ? await readProcessPass() : undefined;
  if (listed && !listed.rows) return unreadable(listed);
  const named =
    platform === "darwin"
      ? await lsofHolders(prefixes, excluded)
      : platform === "win32"
        ? windowsHolders(
            (listed?.rows ?? []).map((row) => row.pid),
            prefixes,
            excluded,
          )
        : await procHolders(prefixes, excluded);
  if (!(named instanceof Map)) return { status: "unreadable", why: named.failed };
  if (named.size === 0) return { status: "checked", holders: [] };
  const pass = listed ?? (await readProcessPass());
  const rows = pass.rows;
  if (!rows) return unreadable(pass);
  const family = ownFamily(rows, options.appPid ?? process.pid, options.protectDescendants ?? true);
  const holders: FolderHolder[] = [];
  for (const row of rows) {
    const holder = named.get(row.pid);
    if (holder === undefined || row.exited || row.pid <= 1) continue;
    if (family.has(row.pid) || options.ownedElsewhere?.(row)) continue;
    if (
      options.startedAt !== undefined &&
      row.bornMs !== undefined &&
      row.bornMs + BIRTH_PRECISION_MS < options.startedAt
    )
      continue;
    holders.push({
      pid: row.pid,
      started: row.started,
      name: cutText(holder.name, 64),
      ...(holder.shared ? { shared: true } : {}),
    });
  }
  return { status: "checked", holders };
}

function unreadable(pass: { failed?: string }): HoldersReading {
  // i18n-exempt: a reading's cause, printed only by this repository's test runs
  return { status: "unreadable", why: pass.failed ?? "the process table could not be read" };
}

/** The program's birth now, or undefined once it is gone or a zombie. */
async function birthOf(
  pid: number,
  read: () => Promise<ProcessReading[] | null>,
): Promise<string | undefined | null> {
  const rows = await read();
  if (!rows) return null;
  const row = rows.find((candidate) => candidate.pid === pid);
  return row && !row.exited ? row.started : undefined;
}

function signal(pid: number, name: NodeJS.Signals): "sent" | "gone" | "refused" {
  try {
    process.kill(pid, name);
    return "sent";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "refused";
  }
}

async function goneWithin(
  holder: FolderHolder,
  ms: number,
  wait: (ms: number) => Promise<void>,
  read: () => Promise<ProcessReading[] | null>,
): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    const birth = await birthOf(holder.pid, read);
    if (birth !== null && birth !== holder.started) return true;
    if (Date.now() >= until) return false;
    await wait(POLL_MS);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Ends one holder: an end request, then a kill after the grace period, each
 * only while its birth reads equal to the one recorded with it, so a number
 * the system gave a new program meanwhile is never signalled. While the
 * table cannot be read nothing is signalled: the holder is left as it is
 * (`survived`, never proven ended). `processes` reads the table in place of
 * the system's own reading.
 */
export async function endHolder(
  holder: FolderHolder,
  options: {
    graceMs?: number;
    wait?: (ms: number) => Promise<void>;
    processes?: () => Promise<ProcessReading[] | null>;
    continueAfterTerm?: boolean;
  } = {},
): Promise<ProgramOutcome> {
  const wait = options.wait ?? sleep;
  const read = options.processes ?? readProcesses;
  const result = (outcome: ProgramOutcome["outcome"]): ProgramOutcome => ({
    pid: holder.pid,
    name: holder.name,
    outcome,
    started: holder.started,
  });
  const before = await birthOf(holder.pid, read);
  if (before !== holder.started) return result(before === null ? "survived" : "gone");
  const term = signal(holder.pid, "SIGTERM");
  if (term !== "sent") return result(term === "gone" ? "gone" : "survived");
  if (options.continueAfterTerm && (await birthOf(holder.pid, read)) === holder.started)
    signal(holder.pid, "SIGCONT");
  if (await goneWithin(holder, options.graceMs ?? HOLDER_GRACE_MS, wait, read))
    return result("ended");
  const still = await birthOf(holder.pid, read);
  if (still !== holder.started) return result(still === null ? "survived" : "ended");
  const kill = signal(holder.pid, "SIGKILL");
  if (kill !== "sent") return result(kill === "gone" ? "ended" : "survived");
  return (await goneWithin(holder, KILL_WAIT_MS, wait, read))
    ? result("killed")
    : result("survived");
}

/** Each program's own short name as the system lists it; one it cannot name is left out. */
async function programNames(pids: readonly number[]): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  if (pids.length === 0) return names;
  const platform = hostPlatform();
  if (platform === "linux") {
    for (const pid of pids) {
      const comm = (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim();
      if (comm) names.set(pid, comm);
    }
  } else if (platform === "win32") {
    for (const [pid, { image }] of readWindowsPlaces(pids, { image: true }) ?? [])
      if (image) names.set(pid, programName(image));
  } else {
    // ps exits 1 when a listed program is gone, and still lists the others.
    const listed = await exec("/bin/ps", ["-o", "pid=,comm=", "-p", pids.join(",")], {
      env: hostEnv({ LC_ALL: "C" }),
      encoding: "utf8",
      timeout: RESOURCE_READ_TIMEOUT_MS,
    }).then(
      ({ stdout }) => stdout,
      (failed: { stdout?: unknown }) => (typeof failed.stdout === "string" ? failed.stdout : ""),
    );
    for (const line of listed.split("\n")) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (match?.[1] && match[2]) names.set(Number(match[1]), basename(match[2].trim()));
    }
  }
  return names;
}

/**
 * Where each of the programs writes against the folders, as a holder of them
 * is judged (docs/leftover-programs.md, "A shared machine"): its files and
 * disks open for writing, or on Windows, which does not list them, whether
 * its program file is under them. One the system says nothing of is left
 * out, and so counts as writing nowhere.
 */
async function writesOf(
  pids: readonly number[],
  folders: readonly string[],
): Promise<Map<number, Writes>> {
  const writes = new Map<number, Writes>();
  if (pids.length === 0) return writes;
  const prefixes = await prefixesOf(folders);
  const platform = hostPlatform();
  if (platform === "linux")
    for (const pid of pids) writes.set(pid, await procWrites(pid, prefixes));
  else if (platform === "win32") {
    for (const [pid, { image }] of readWindowsPlaces(pids, { image: true }) ?? [])
      if (image) writes.set(pid, { inside: under(image, prefixes), outside: false });
  } else {
    const listed = await readLsof(["-F", "pcfatn", "-p", pids.join(",")], {
      timeoutMs: RESOURCE_READ_TIMEOUT_MS,
    });
    for (const [pid, program] of lsofPrograms(listed ?? "", prefixes, []))
      writes.set(pid, program.writes);
  }
  return writes;
}

/**
 * Ends what a task's shell commands left running in their own process groups
 * (`ShellGroups`; docs/leftover-programs.md, "When a waiting crewmate's client
 * lets go"): each program still in a group `shells` keeps, wherever it works
 * now and whoever adopted it, other than the app, what it still runs, a
 * group another live task declared (`ownedElsewhere`), and a virtual machine
 * or container runtime other work may share, judged by where it writes
 * against the task's `folders` as at the close (`mayBeShared`): such a
 * machine stays in the group of the command that started it, as
 * `podman machine start` leaves it on a Mac. A program whose name was not
 * read is left too, since it may be such a machine and one that cannot be
 * told counts as shared. A group number the system gave a new group
 * meanwhile is told apart by its leader's birth while that leader lives
 * (`inCrewShell`), and is no longer kept once the old group was found gone
 * (`ShellGroups`). Each ends as `endHolder` ends a holder; while the process
 * table cannot be read, nothing is signalled. `names` reads the programs'
 * names in place of the system's own reading.
 */
export async function endShellLeftovers(
  shells: (group: number) => ShellGroup | undefined,
  folders: readonly string[],
  options: Pick<HolderOptions, "appPid" | "ownedElsewhere"> & {
    graceMs?: number;
    names?: (pids: readonly number[]) => Promise<Map<number, string>>;
  } = {},
): Promise<ProgramOutcome[]> {
  const rows = await readProcesses();
  if (!rows) return [];
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const family = ownFamily(rows, options.appPid ?? process.pid, true);
  const members = rows.filter(
    (row) =>
      !row.exited &&
      row.pid > 1 &&
      !family.has(row.pid) &&
      !options.ownedElsewhere?.(row) &&
      inCrewShell(row, byPid, shells),
  );
  const names = await (options.names ?? programNames)(members.map((row) => row.pid));
  const named = members.flatMap((row) => {
    const name = names.get(row.pid);
    return name === undefined ? [] : [{ row, name }];
  });
  const writes = await writesOf(
    named.filter(({ name }) => isRuntime(name)).map(({ row }) => row.pid),
    folders,
  );
  const left = named.filter(
    ({ row, name }) => !mayBeShared(name, writes.get(row.pid) ?? NO_WRITES),
  );
  return Promise.all(
    left.map(({ row, name }) =>
      endHolder(
        { pid: row.pid, started: row.started, name: cutText(name, 64) },
        options.graceMs !== undefined ? { graceMs: options.graceMs } : {},
      ),
    ),
  );
}
