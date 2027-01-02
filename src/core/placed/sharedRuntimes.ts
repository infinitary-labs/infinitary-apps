/**
 * Whether a program that holds a task's folder is a virtual machine or a
 * container runtime other work may share (docs/leftover-programs.md, "A
 * shared machine"). A machine holds a folder only because a container or a
 * guest mounts it, so a task's folder says nothing about whose machine it is;
 * where the machine writes does. A task's own machine keeps its disk under
 * the task's folders. Docker Desktop's or Colima's keeps it elsewhere.
 */

/** How the names of these programs begin, in lower case. */
const RUNTIMES = [
  "com.apple.virtualization.",
  "com.docker.",
  // i18n-exempt: a program's own name
  "docker desktop",
  "dockerd",
  "containerd",
  "buildkitd",
  "rootlesskit",
  "crio",
  "k3s",
  "container-apiserver",
  "container-runtime",
  "limactl",
  "colima",
  "orbstack",
  // i18n-exempt: a program's own name
  "rancher desktop",
  "vfkit",
  "krunkit",
  "gvproxy",
  "hyperkit",
  "qemu-system-",
  "qemulauncher",
  "firecracker",
  "cloud-hypervis",
  "vboxheadless",
  "vboxsvc",
  "virtualboxvm",
  "vmware-vmx",
  "prl_vm_app",
  "prl_disp_service",
  "multipassd",
] as const;

/** Docker's command line under its installed name: a client, which ends without its machine. */
const CLIENT = "com.docker.cli";

/** Serves a machine's mounted folders and writes nothing else, so what it writes never shows whose it is. */
const FOLDER_SERVER = "virtiofsd";

/** How long a name each reading lists before it cuts it: a Mac's lsof, Linux's /proc, and one known to be whole. */
const CUT_AT = { lsof: 31, proc: 15, whole: Number.POSITIVE_INFINITY } as const;
export type NameReading = keyof typeof CUT_AT;

/**
 * A name as `RUNTIMES` spells it. Nix keeps a program it wraps as
 * `.limactl-wrapped`, or with `_` after it when wrapped again, and runs that
 * file, so the system lists that name. A name as long as its reading's cut can
 * have lost its `-wrapped`, so it counts too; any other dotted name is a
 * program of its own.
 */
function plainName(name: string, reading: NameReading): string {
  const lower = name.toLowerCase();
  const nix = /^\..+-wrapped_*$/.test(lower) || name.length >= CUT_AT[reading];
  return nix ? lower.replace(/^\./, "") : lower;
}

export function isRuntime(name: string, reading: NameReading): boolean {
  const lower = plainName(name, reading);
  if (lower.startsWith(CLIENT)) return false;
  return lower.startsWith(FOLDER_SERVER) || RUNTIMES.some((known) => lower.startsWith(known));
}

/** Where a program has files open for writing, against the task's folders. */
export type Writes = { inside: boolean; outside: boolean };

/**
 * Whether other work may share the runtime. Only one that writes under the
 * task's folders and nowhere else is the task's own: ending a shared machine
 * stops other work's containers, while leaving a task's own costs memory, so
 * one that cannot be told counts as shared.
 */
export function mayBeShared(name: string, writes: Writes, reading: NameReading): boolean {
  if (!isRuntime(name, reading)) return false;
  if (plainName(name, reading).startsWith(FOLDER_SERVER)) return true;
  return writes.outside || !writes.inside;
}
