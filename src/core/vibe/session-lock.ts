import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  readdir,
  readFile,
  readlink,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { hostEnv } from "../hostEnv";
import { readEnvVar } from "./env";
import { resolveVibeHome } from "./vibe-home";

/**
 * Cross-process claim on one Vibe conversation.
 *
 * Pi can run several processes over the same session file: a second terminal
 * resumes it, or the file was copied. Each of them would load the same persisted
 * Vibe session and append a different transcript to it, which no amount of
 * in-process bookkeeping can see. The claim therefore lives on disk, keyed by
 * Vibe session id, for this user on this machine.
 *
 * Each claiming process publishes its own file naming itself, never one shared
 * file, and then looks for other live claimants. Ownership requires publishing
 * first and finding nobody else, which is what makes concurrent claims safe: two
 * processes racing to claim the same conversation each see the other and both
 * withdraw instead of both winning. The loser starts a cold conversation, which
 * is the only harmless outcome.
 *
 * A record names the owning pid together with the boot id and process start time
 * it belongs to, so a claim left behind by a crash, a reboot, or a recycled pid is
 * recognised as stale and removed rather than blocking resumption forever. Where
 * the platform has no `/proc`, liveness rests on the pid alone, so a recycled pid
 * can keep a stale claim looking live: that blocks a resume, it never grants a
 * second writer.
 *
 * The claims live inside the Vibe home, because that is the one thing two
 * processes able to load the same conversation necessarily share: `$TMPDIR` is
 * per-environment, so a container with a private temp directory would get a
 * namespace of its own and claim a conversation another process already holds,
 * and `$HOME`/`$XDG_CACHE_HOME` separate a container from the terminal that
 * shares the same Vibe home through `$VIBE_HOME`. Vibe's own locks sit under its
 * home for the same reason. A home shared over a network then becomes
 * visible to both machines: a claim naming another machine is kept rather than
 * judged, because nothing here can tell a live process there from a dead one.
 */

/**
 * Where this account's Vibe state lives: its explicit `VIBE_HOME` from the
 * caller or the process environment. Never falls back to `~/.vibe`: Vibe
 * homes are per-account folders owned by the vault.
 */
export function configuredVibeHome(
  explicit?: string,
  env: NodeJS.ProcessEnv = hostEnv(),
): string | undefined {
  const configured = explicit?.trim() || readEnvVar(env, "VIBE_HOME")?.trim();
  if (!configured) return undefined;
  try {
    return resolveVibeHome({ ...env, VIBE_HOME: configured });
  } catch {
    return undefined;
  }
}

function lockRoot(home: string): string {
  return join(resolve(home), ".pi-vibe-acp", "locks");
}
const CLAIM_SUFFIX = ".claim";
/** Temp files carry the writer's pid: `<claim>.<pid>.<n>.tmp`. */
const TEMP_PATTERN_SUFFIX = ".tmp";
const TEMP_OWNER = /\.(\d+)\.\d+\.tmp$/;
let tempCounter = 0;

interface LockOwner {
  pid: number;
  /** Absent on platforms without `/proc`; liveness then rests on the pid alone. */
  boot?: string;
  start?: string;
  /** PID namespace of the owner: the same pid means a different process in each. */
  ns?: string;
  /** `/etc/machine-id`: which host wrote the claim, for a home shared over the network. */
  machine?: string;
}

export type SessionClaim =
  | { ok: true }
  /** Another process owns this conversation. */
  | { ok: false; reason: "held"; owner: { pid: number; remote: boolean } }
  /** No claim could be written or read; treat as unowned by this process. */
  | { ok: false; reason: "unavailable" };

/** Where the claims for one Vibe session live. Exported for tests and support. */
export function sessionLockDir(vibeSessionId: string, home?: string): string | undefined {
  const root = configuredVibeHome(home);
  if (!root) return undefined;
  const digest = createHash("sha256").update(vibeSessionId).digest("hex").slice(0, 32);
  return join(lockRoot(root), digest);
}

/** The claim files currently sitting in one session's directory. */
export async function sessionClaimFiles(vibeSessionId: string, home?: string): Promise<string[]> {
  try {
    const dir = sessionLockDir(vibeSessionId, home);
    if (!dir) return [];
    return (await readdir(dir))
      .filter((name) => name.endsWith(CLAIM_SUFFIX))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/**
 * Claim a Vibe session for this process, or report the live owner.
 *
 * Claiming twice from the same process succeeds: Pi re-adopts a persisted
 * session on every `session_start` and branch move, and a worker is claimed both
 * when it is created and when its conversation becomes resumable.
 */
export async function claimSessionLock(
  vibeSessionId: string,
  home?: string,
): Promise<SessionClaim> {
  const root = configuredVibeHome(home);
  const dir = sessionLockDir(vibeSessionId, root);
  if (!root || !dir) return { ok: false, reason: "unavailable" };
  const me = await selfToken();
  const sweep = sweeping.get(root);
  if (sweep) await sweep;
  else {
    const task = sweepStaleSessionLocks(root).then(
      () => undefined,
      () => undefined,
    );
    sweeping.set(root, task);
    await task;
  }
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const mine = join(dir, claimName(me));
  // Publishing first, finding nobody else second: a process that sees another
  // live claimant has not claimed anything, whoever wrote first.
  let published = await publish(mine, `${JSON.stringify({ ...me, at: Date.now() })}\n`);
  if (published === "missing") {
    // A sweep in another process removed the directory between our mkdir and
    // this link. Recreate it and publish again rather than reporting a failure
    // that would leave a live conversation unclaimed.
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    } catch {
      return { ok: false, reason: "unavailable" };
    }
    published = await publish(mine, `${JSON.stringify({ ...me, at: Date.now() })}\n`);
  }
  if (published === "error" || published === "missing") return { ok: false, reason: "unavailable" };

  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    // Nothing was learned, so this process has not claimed anything; its file
    // must not stay behind as a claim nobody will release.
    await discardMine(dir, mine, me);
    return { ok: false, reason: "unavailable" };
  }
  let foreign: LockOwner | undefined;
  for (const name of names) {
    if (!name.endsWith(CLAIM_SUFFIX)) continue;
    const path = join(dir, name);
    const owner = await readLock(path);
    // Our own file is recognised by the record, not the name: a name could
    // coincide with another host's on a shared home, and this must never treat
    // their claim as its own.
    if (owner !== undefined && sameOwner(owner, me)) continue;
    if (owner !== undefined && (await isLive(owner))) {
      foreign = foreign ?? owner;
      continue;
    }
    // A claim file is written once and never rewritten, so a dead owner's file
    // stays dead; removing it cannot take a live claim away from anyone.
    await discard(path);
  }
  if (foreign !== undefined) {
    await discardMine(dir, mine, me);
    return {
      ok: false,
      reason: "held",
      owner: { pid: foreign.pid, remote: await isRemote(foreign) },
    };
  }
  return { ok: true };
}

/**
 * Whether a pid named in a claim is still running.
 *
 * A diagnostic quotes an owner pid from a refusal that may be turns old, so it asks
 * again before asserting that another process is live.
 */
export async function isLockOwnerAlive(pid: number): Promise<boolean> {
  return isRunning(pid);
}

/**
 * Release a claim this process holds.
 *
 * The identity check lives in `discardMine`, so this cannot remove a claim that
 * names another process even if the file sits at this process's own name.
 */
export async function releaseSessionLock(vibeSessionId: string, home?: string): Promise<void> {
  const dir = sessionLockDir(vibeSessionId, home);
  if (!dir) return;
  const me = await selfToken();
  await discardMine(dir, join(dir, claimName(me)), me);
}

let selfReading: Promise<LockOwner> | undefined;
/** The sweep is maintenance, not something every claim should pay for. */
const sweeping = new Map<string, Promise<void>>();

/**
 * Remove claims whose owner is gone.
 *
 * Every process that claims and exits leaves its file behind, and a dev
 * machine's temp directory is not swept by the OS, so this runs once per process
 * on the first claim. It uses the same liveness test as a claim, so a live
 * claim, including this process's own, is never removed.
 */
export async function sweepStaleSessionLocks(home?: string): Promise<number> {
  const root = configuredVibeHome(home);
  if (!root) return 0;
  let dirs: string[];
  try {
    dirs = (await readdir(lockRoot(root), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of dirs) {
    const dir = join(lockRoot(root), name);
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      continue;
    }
    let emptied = 0;
    for (const file of files) {
      if (file.endsWith(TEMP_PATTERN_SUFFIX)) {
        // A process killed between writing its temp file and linking it leaves
        // nothing but litter; only a live writer's temp file is worth keeping.
        const pid = Number(TEMP_OWNER.exec(file)?.[1] ?? 0);
        if (pid > 0 && !(await isRunning(pid)) && (await remove(join(dir, file)))) emptied += 1;
        continue;
      }
      if (!file.endsWith(CLAIM_SUFFIX)) continue;
      const path = join(dir, file);
      const owner = await readLock(path);
      if (owner && (await isLive(owner))) continue;
      if (await remove(path)) {
        removed += 1;
        emptied += 1;
      }
    }
    if (emptied === 0) continue;
    // Only a directory this sweep emptied is removed, and only when nothing is
    // left: another process may have created it for a claim it is publishing.
    await rmdir(dir).catch(() => undefined);
  }
  return removed;
}

/** The name of one process's claim file. Identity is in the name, not just the record. */
function claimName(owner: LockOwner): string {
  const start = owner.start ?? "na";
  const boot = owner.boot?.slice(0, 8) ?? "na";
  return `${owner.pid}-${start}-${boot}${CLAIM_SUFFIX}`;
}

function sameOwner(a: LockOwner, b: LockOwner): boolean {
  if (a.pid !== b.pid) return false;
  if (a.start !== undefined && b.start !== undefined && a.start !== b.start) return false;
  if (a.boot !== undefined && b.boot !== undefined && a.boot !== b.boot) return false;
  // Same pid in another namespace is another process, and its claim is not ours
  // to release.
  if (a.ns !== undefined && b.ns !== undefined && a.ns !== b.ns) return false;
  if (a.machine !== undefined && b.machine !== undefined && a.machine !== b.machine) return false;
  return true;
}

async function selfToken(): Promise<LockOwner> {
  selfReading ??= (async () => {
    const [boot, start, ns, machine] = await Promise.all([
      readBootId(),
      readStartToken(process.pid),
      readPidNamespace(),
      readMachineId(),
    ]);
    return {
      pid: process.pid,
      ...(boot === undefined ? {} : { boot }),
      ...(start === undefined ? {} : { start }),
      ...(ns === undefined ? {} : { ns }),
      ...(machine === undefined ? {} : { machine }),
    };
  })();
  return selfReading;
}

/** Whether a claim was published by a host other than this one. */
async function isRemote(owner: LockOwner): Promise<boolean> {
  const mine = await readMachineId();
  return owner.machine !== undefined && mine !== undefined && owner.machine !== mine;
}

/**
 * Publish a claim file atomically.
 *
 * A temp file hard-linked into place means a reader never sees a half-written
 * record: the link either exists complete or does not exist. That matters here,
 * because an unreadable file would be treated as a dead owner's and removed.
 */
async function publish(
  path: string,
  content: string,
): Promise<"created" | "exists" | "missing" | "error"> {
  tempCounter += 1;
  const temp = `${path}.${process.pid}.${tempCounter}.tmp`;
  try {
    await writeFile(temp, content, { mode: 0o600 });
    await link(temp, path);
    return "created";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return "exists";
    return code === "ENOENT" ? "missing" : "error";
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

/** Remove this process's own claim, and its directory once nothing else is in it. */
async function discardMine(dir: string, mine: string, me: LockOwner): Promise<void> {
  const owner = await readLock(mine);
  if (owner && !sameOwner(owner, me)) return;
  await discard(mine);
  await rmdir(dir).catch(() => undefined);
}

async function readLock(path: string): Promise<LockOwner | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<LockOwner>;
    if (typeof parsed.pid !== "number" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
      return undefined;
    }
    return {
      pid: parsed.pid,
      ...(typeof parsed.boot === "string" ? { boot: parsed.boot } : {}),
      ...(typeof parsed.start === "string" ? { start: parsed.start } : {}),
      ...(typeof parsed.ns === "string" ? { ns: parsed.ns } : {}),
      ...(typeof parsed.machine === "string" ? { machine: parsed.machine } : {}),
    };
  } catch {
    return undefined;
  }
}

async function isLive(owner: LockOwner): Promise<boolean> {
  const me = await selfToken();
  if (sameOwner(owner, me)) return true;
  // A claim from another machine sharing this home may belong to a process
  // running right now, and its pid, boot id and start time say nothing here.
  // Keeping it refuses a resume; taking it over would grant a second writer, so
  // a claim left behind on that machine costs a manual cleanup instead.
  if (await isRemote(owner)) return true;
  // A different boot cannot be running a process from this one, whatever the pid
  // now refers to.
  if (owner.boot !== undefined && me.boot !== undefined && owner.boot !== me.boot) return false;
  // A pid in another namespace names a process this one cannot inspect. Treating
  // it as gone would hand the conversation to a second writer, so the claim
  // stands until its owner releases it or the sweeper's own namespace can see it.
  if (owner.ns !== undefined && me.ns !== undefined && owner.ns !== me.ns) return true;
  if (!(await isRunning(owner.pid))) return false;
  const current = await readStartToken(owner.pid);
  // Alive pid, different start time: the pid was recycled by an unrelated
  // process, so the claim belongs to nobody.
  if (owner.start !== undefined && current !== undefined && owner.start !== current) return false;
  return true;
}

async function isRunning(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM means it exists and belongs to another user.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  // A child nobody reaped still answers `kill(pid, 0)`, but it will never write
  // again, so its claim is dead whatever the signal table says.
  return (await readProcessState(pid)) !== "Z";
}

/** `Z` for a zombie: a process that has exited but has not been reaped. */
async function readProcessState(pid: number): Promise<string | undefined> {
  const stat = await readProcStat(pid);
  return stat?.state;
}

async function discard(path: string): Promise<void> {
  await remove(path);
}

/** Remove a file and report whether this call is the one that removed it. */
async function remove(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch {
    // Someone else swept it first, which is the same outcome.
    return false;
  }
}

async function readStartToken(pid: number): Promise<string | undefined> {
  // starttime is field 22 of the line, the 20th after `comm`.
  return (await readProcStat(pid))?.fields[19];
}

async function readPidNamespace(): Promise<string | undefined> {
  try {
    // A namespace is a symlink; reading it as a file fails with EINVAL.
    return (await readlink("/proc/self/ns/pid")) || undefined;
  } catch {
    return undefined;
  }
}

/** `state` is field 3 of `/proc/<pid>/stat`, first after the parenthesised `comm`. */
async function readProcStat(pid: number): Promise<{ state: string; fields: string[] } | undefined> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    // `comm` is parenthesised and may contain spaces and parentheses of its own.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0] ?? "", fields };
  } catch {
    return undefined;
  }
}

async function readBootId(): Promise<string | undefined> {
  try {
    return (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * This host's identity, so a claim can say which machine wrote it.
 *
 * Two files carry it because the second is the older location; without either,
 * a claim naming another machine cannot be recognised and liveness falls back to
 * the pid and boot rules.
 */
let machineReading: Promise<string | undefined> | undefined;
function readMachineId(): Promise<string | undefined> {
  machineReading ??= (async () => {
    let found = "";
    for (const path of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      try {
        found = (await readFile(path, "utf8")).trim();
      } catch {
        continue;
      }
      if (found) break;
    }
    return found || undefined;
  })();
  return machineReading;
}
