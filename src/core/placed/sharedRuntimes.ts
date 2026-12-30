/**
 * Whether a program that holds a task's folder is a virtual machine or a
 * container runtime other work may share (docs/leftover-programs.md, "A
 * shared machine"). A machine holds a folder only because a container or a
 * guest mounts it, so a task's folder says nothing about whose machine it is;
 * where the machine writes does. A task's own machine keeps its disk under
 * the task's folders. Docker Desktop's or Colima's keeps it elsewhere.
 */

/** How the names of these programs begin, in lower case. Linux cuts a name to 15 characters and a Mac to 31. */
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
  // What a rootless Podman container runs on, each started apart from the rest.
  "conmon",
  "slirp4netns",
  "pasta",
  "rootlessport",
  "aardvark-dns",
  "catatonit",
  "fuse-overlayfs",
  // What another machine runs on, started apart from it too.
  "passt",
  "swtpm",
  "vboxxpcomipcd",
  // i18n-exempt: a program's own name
  "podman pause",
] as const;

/** Docker's command line under its installed name: a client, which ends without its machine. */
const CLIENT = "com.docker.cli";

/** Serves a machine's mounted folders and writes nothing else, so what it writes never shows whose it is. */
const FOLDER_SERVER = "virtiofsd";

export function isRuntime(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(CLIENT)) return false;
  return lower.startsWith(FOLDER_SERVER) || RUNTIMES.some((known) => lower.startsWith(known));
}

/** The machine programs that reach their machine over one ssh connection, which runs apart from them. */
const REACHED_BY_SSH = ["limactl", "colima"] as const;

/**
 * Whether a program may be the connection a running machine is reached
 * over: ending it cuts every port the machine forwards, and nothing the
 * system lists ties it to the machine, so any ssh counts while one runs.
 */
export function reachesMachine(name: string, running: readonly string[]): boolean {
  return name === "ssh" && REACHED_BY_SSH.some((machine) => running.includes(machine));
}

/** Where a program has files open for writing, against the task's folders. */
export type Writes = { inside: boolean; outside: boolean };

/**
 * Whether other work may share the runtime. Only one that writes under the
 * task's folders and nowhere else is the task's own: ending a shared machine
 * stops other work's containers, while leaving a task's own costs memory, so
 * one that cannot be told counts as shared.
 */
export function mayBeShared(name: string, writes: Writes): boolean {
  if (!isRuntime(name)) return false;
  if (name.toLowerCase().startsWith(FOLDER_SERVER)) return true;
  return writes.outside || !writes.inside;
}
