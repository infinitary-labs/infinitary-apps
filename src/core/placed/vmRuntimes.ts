import { basename, dirname } from "node:path";
import type { ProgramFiles } from "./openFiles";
import type { ProcessReading } from "./processResources";
import { prefixesOf, under } from "./workingFolders";

/**
 * Which programs belong to a virtual machine or container runtime the whole
 * computer shares: Docker Desktop, Colima and Lima (docs/leftover-programs.md,
 * "A shared virtual machine"). Such a program holds a task's folder because
 * a container mounted it or a shell there started the runtime, and ending
 * it stops every container on the computer.
 */

/** Nix runs a wrapped program from a file named `.limactl-wrapped`. */
const nameOf = (program: string): string =>
  basename(program.replace(/\\/g, "/"))
    .replace(/\.exe$/i, "")
    .replace(/^\.(.+)-wrapped_*$/, "$1");

/**
 * Docker's own command (`docker`, `com.docker.cli` in some versions) is left
 * out: one left running is an ordinary leftover, and ending it ends no
 * container program.
 */
function runtimeProgram(program: string | undefined): boolean {
  if (!program) return false;
  const name = nameOf(program);
  return (
    // The system's process for a machine, whichever app asked for it: the
    // system starts it, so nothing in the process table says which app did.
    name === "com.apple.Virtualization.VirtualMachine" ||
    name === "limactl" ||
    name === "colima" ||
    (name.startsWith("com.docker.") && name !== "com.docker.cli") ||
    /^Docker Desktop( Helper.*)?$/.test(name)
  );
}

/** Lima's program for a running machine keeps this socket in the machine's own folder. */
const LIMA_SOCKET = "ha.sock";
/** Its detached ssh connection keeps this one there, bound under a longer name while it is made. */
const LIMA_SSH_SOCKET = /^ssh\.sock(\.|$)/;

/**
 * The holders that belong to a shared runtime. Besides the runtime's own
 * programs these are what they started, such as qemu, and the ssh connection
 * Lima detaches, which carries the machine's forwarded ports.
 * A Lima machine kept inside `prefixes`, the closing task's folders, is the
 * task's own: its disk goes with the folder, so its limactl and what that
 * started are left out. Only the socket says so, never another open file: a
 * shared machine may hold a file there too, read through a mounted folder.
 */
export async function sharedRuntimes(
  holders: Iterable<number>,
  rows: readonly ProcessReading[],
  { programs, filesOf }: ProgramFiles,
  prefixes: readonly string[],
): Promise<Set<number>> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const lines = new Map([...holders].map((pid) => [pid, lineOf(pid, byPid)]));
  const lima = [...programs].filter(([, program]) => nameOf(program) === "limactl");
  const files = await filesOf(new Set([...lines.values(), lima.map(([pid]) => pid)].flat()));
  const machines = lima.flatMap(([pid]) =>
    (files.get(pid) ?? [])
      .filter((file) => basename(file) === LIMA_SOCKET)
      .map((file) => ({ pid, folder: dirname(file) })),
  );
  const own = new Set(
    machines.filter(({ folder }) => under(folder, prefixes)).map(({ pid }) => pid),
  );
  const shared = await prefixesOf(
    machines.filter(({ pid }) => !own.has(pid)).map(({ folder }) => folder),
  );
  const sharedSsh = (pid: number) =>
    (files.get(pid) ?? []).some(
      (file) => LIMA_SSH_SOCKET.test(basename(file)) && under(file, shared),
    );
  const found = new Set<number>();
  for (const [holder, line] of lines) {
    if (line.some((pid) => own.has(pid))) continue;
    if (line.some((pid) => runtimeProgram(programs.get(pid)) || sharedSsh(pid))) found.add(holder);
  }
  return found;
}

/** The program and every program above it, nearest first. */
function lineOf(pid: number, byPid: ReadonlyMap<number, ProcessReading>): number[] {
  const line = [pid];
  for (let row = byPid.get(pid); row && row.parent > 1 && !line.includes(row.parent); ) {
    line.push(row.parent);
    row = byPid.get(row.parent);
  }
  return line;
}
