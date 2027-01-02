import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { arch, availableParallelism, homedir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { providerFailed, refused } from "../../lib/protocol.ts";
import {
  call,
  type Found,
  lastLine,
  type NewContainer,
  type Output,
  type Questions,
  type Runtime,
  type RuntimeEnv,
  type RuntimeHost,
  type Size,
} from "../container/runtimes.ts";

/** The first Lima that fails a command sent to a stopped machine: 2.0 runs nothing and says it passed. */
const LIMA_FROM = [2, 1] as const;
const KVM = "/dev/kvm";
const ANSWER_MS = 300_000;
const ANSWER_ONCE_MS = 15_000;
const LOOK_MS = 200;
const REMOVAL_TURNS = 10;
/** The disk grows as it is written, up to this. */
const DISK = "100GiB";

export const SIZES: { usual: Size; least: Size } = {
  usual: { cpus: 2, memoryMiB: 4096 },
  least: { cpus: 1, memoryMiB: 512 },
};

const ARCHES = { amd64: "x86_64", arm64: "aarch64" } as const;

/**
 * QEMU's own network hands what a guest sends to these addresses to the
 * computer's loopback, where programs listen that trust whoever can reach
 * them, and has no setting against it. So the guest itself sends nothing
 * there but questions to the name server, the answers of its SSH server and
 * the renewal of its address. Each start checks that it holds, and for the
 * rules themselves, since a route the guest has not learned yet also fails.
 */
const CLOSE_LOOPBACK = `
close_loopback() {
  command -v ip >/dev/null || return 1
  {
    ip rule add pref 10 to 192.168.5.3 lookup main
    ip rule add pref 11 to 192.168.5.0/24 ipproto tcp sport 22 lookup main
    ip rule add pref 12 to 192.168.5.0/24 ipproto udp dport 67 lookup main
    ip rule add pref 13 to 192.168.5.0/24 prohibit
    ip -6 rule add pref 10 to fec0::3 lookup main
    ip -6 rule add pref 13 to fec0::/64 prohibit
  } 2>/dev/null
  ip rule | grep -q '^13:.* 192.168.5.0/24 .*prohibit' || return 1
  ! ip route get 192.168.5.2 >/dev/null 2>&1 || return 1
  # A guest without IPv6 has no such way.
  [ -e /proc/net/if_inet6 ] || return 0
  ip -6 rule | grep -q '^13:.* fec0::/64 .*prohibit' && ! ip -6 route get fec0::2 >/dev/null 2>&1
}
`;

/** At each boot of the guest, one the guest asked for itself included. */
const BOOT = `#!/bin/sh
mkdir -p /etc/ssh/sshd_config.d /etc/systemd/networkd.conf.d
# Every command of a task is one session of the same connection.
echo 'MaxSessions 1000' >/etc/ssh/sshd_config.d/10-workenv.conf
# Else a restart of the network drops the rules below.
printf '[Network]\\nManageForeignRoutingPolicyRules=no\\n' >/etc/systemd/networkd.conf.d/10-workenv.conf
systemctl reload ssh 2>/dev/null || systemctl reload sshd
${CLOSE_LOOPBACK}
close_loopback
`;

/**
 * After each start, as the guest's own user: closes the way to the computer's
 * loopback, makes the workspace, and says the PATH a person's own shell has.
 * A computer that lost its power before the guest wrote its new SSH keys to its
 * disk leaves a guest nobody reaches again, so they are written out here.
 */
const PREPARE = `
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }
as_root /bin/sh -c "$2
close_loopback" >/dev/null || { echo "its network still reaches this computer's own ports" >&2; exit 3; }
if [ ! -d "$1" ]; then
  top=$1
  while parent=$(dirname -- "$top") && [ ! -e "$parent" ]; do top=$parent; done
  mkdir -p -- "$1" 2>/dev/null || {
    as_root mkdir -p -- "$1" && as_root chown -R "$(id -u):$(id -g)" "$top" || exit 1
  }
fi
[ -w "$1" ] || { echo "$1 cannot be written by $(id -un)" >&2; exit 1; }
sync
"\${SHELL:-/bin/sh}" -lc 'printf "\\n%s\\n" "$PATH"' 2>/dev/null </dev/null | tail -n 1
`;

/**
 * <folder> <machine> <make, start or stop>: one caller at a time, whose lock ends
 * with it and is not left to the machine. A machine whose making was cut short
 * is made again. Destroy marks first and deletes second, and this looks for the
 * mark after it made or started one, so that whichever comes last deletes it.
 * A stop has the guest write out its files first: Lima asks it to turn itself
 * off, but cuts one that takes too long as a power cut does.
 */
const TURN = `
exec 9>"$1/lock" && flock 9 || exit 1
lima() { limactl --tty=false "$@" 9>&-; }
refuse_destroyed() {
  [ -e "$1/destroyed" ] || return 0
  lima delete --force "$2" >/dev/null 2>&1
  echo "the environment was destroyed" >&2
  exit 1
}
refuse_destroyed "$@"
state() { limactl list --format '{{.Status}}' "$1" 9>&-; }
if [ "$3" = stop ]; then
  case $(state "$2") in
    Running)
      timeout 300 limactl --log-level=error shell --tty=false --workdir=/ "$2" sync 9>&- || {
        echo "the guest did not write out its files" >&2
        exit 1
      }
      lima stop "$2"
      ;;
    Stopped) ;;
    Broken) lima stop --force "$2" ;;
    *) exit 1 ;;
  esac
  exit
fi
if [ ! -e "$1/created" ]; then
  lima delete --force "$2" >/dev/null 2>&1
  lima create --name "$2" "$1/lima.yaml" || {
    code=$?
    lima delete --force "$2" >/dev/null 2>&1
    exit "$code"
  }
  : >"$1/created"
fi
refuse_destroyed "$@"
[ "$3" = start ] || exit 0
case $(state "$2") in
  Running) exit 0 ;;
  Stopped) ;;
  # Half of it has ended, and a start refuses what is left.
  *) lima stop --force "$2" >/dev/null 2>&1 ;;
esac
lima start "$2" || exit 1
refuse_destroyed "$@"
`;

type Machine = { name: string; status: string; dir: string };

/** Why an image did not arrive that is not the image's own fault. */
const OUTSIDE = /space|network|timed? ?out|offline|connect|no such host|resolve|temporary/i;
const ABSENT = /unmatched instances|does not exist/;
const digits = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);
const prefixOf = (owner: string) => `workenv-${digits(owner, 12)}-`;

/**
 * What Lima's own list calls the machine behind a name of the driver's, by its owner's label.
 * Short, since a socket's path in the machine's folder takes 108 characters at most.
 */
export const machineOf = (name: string, owner: string) =>
  `${prefixOf(owner)}${name.replace(/^workenv-/, "").slice(0, 16)}`;

/** The words of the last line Lima logged, which it writes as level and message. */
export function saidBy(text: string): string {
  const line = lastLine(text);
  const quoted = /\bmsg=("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
  try {
    if (quoted) return String(JSON.parse(quoted));
    if (line.startsWith("{")) return String((JSON.parse(line) as { msg?: string }).msg ?? line);
  } catch {
    // A line of another shape is its own words.
  }
  return line;
}

/** What starts a program so that the system counts it as its task's, as the app does; absent, as it is. */
export type Launch = (
  labels: Readonly<Record<string, string>>,
  file: string,
  args: readonly string[],
) => { file: string; args: readonly string[] };

/**
 * Lima's machines on Linux, behind the same driver as containers and Tart's.
 * A machine's name holds its owner, and the rest is in the folder the driver
 * keeps of each id, beside its own record (`FileLedger`).
 */
export class Lima implements Runtime {
  readonly name = "lima";
  readonly isolation = "vm";
  readonly wholeCpus = true;
  readonly #folder: string;
  readonly #ownerLabel: string;
  readonly #env: RuntimeEnv;
  readonly #questions: Questions | undefined;
  readonly #launch: Launch;

  constructor(
    /** The ledger's folder. */
    folder: string,
    /** The label that says whose a machine is. */
    ownerLabel: string,
    env: RuntimeEnv = () => process.env,
    /** Ends the program answering `host` or `list`, as `RUNTIMES` says of the containers'. */
    questions?: Questions,
    launch: Launch = (_labels, file, args) => ({ file, args }),
  ) {
    this.#folder = folder;
    this.#ownerLabel = ownerLabel;
    this.#env = env;
    this.#questions = questions;
    this.#launch = launch;
  }

  sizeOf() {
    return SIZES;
  }

  async host(): Promise<RuntimeHost> {
    const guests = arch() === "x64" ? "amd64" : arch();
    if (process.platform !== "linux" || (guests !== "amd64" && guests !== "arm64"))
      throw providerFailed("Lima's machines need a Linux computer here", false);
    const said = await call("limactl", ["--version"], this.#env, this.#questions);
    if (said.code !== 0) throw providerFailed(`limactl --version: ${saidBy(said.stderr)}`, false);
    if (!takesVersion(said.stdout))
      throw providerFailed(`this needs Lima ${LIMA_FROM.join(".")} or newer`, false);
    return {
      arch: guests,
      cpus: availableParallelism(),
      memoryMiB: Math.floor(totalmem() / 2 ** 20),
      limitsCpus: true,
      limitsMemory: true,
      systems: ["linux"],
      capabilities: {
        base: ["vmImage"],
        workspace: ["inside"],
        folders: false,
        egress: ["open"],
        lease: "none",
        methods: ["environment/stop", "environment/start"],
      },
    };
  }

  #file(name: string, file: string): string {
    return join(this.#folder, name, file);
  }

  async #read(name: string, file: string): Promise<string | undefined> {
    try {
      return await readFile(this.#file(name, file), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async #write(name: string, file: string, text: string): Promise<void> {
    await mkdir(join(this.#folder, name), { recursive: true, mode: 0o700 });
    const draft = this.#file(name, `draft-${randomUUID()}`);
    await writeFile(draft, text, { mode: 0o600 });
    await rename(draft, this.#file(name, file));
  }

  async create(container: NewContainer): Promise<void> {
    const { name, image, labels, env } = container;
    // Lima also takes a path on this computer and its own templates, which can hold commands it runs here.
    if (!isImage(image)) throw refused("base.vmImage", "it is not an https address of a disk");
    await refuseNoKvm();
    // Written first: a machine made just before the driver ends is still found.
    await this.#write(name, "kept", JSON.stringify(labels));
    await this.#write(name, "workspace", env.WORKENV_WORKSPACE ?? "/");
    await this.#write(name, "lima.yaml", JSON.stringify(configOf(container)));
    await this.#write(name, "machine", machineOf(name, labels[this.#ownerLabel] ?? ""));
    await this.#turn(name, "make");
  }

  async #get(machine: string, questions?: Questions): Promise<Machine | undefined> {
    const args = ["list", "--format", "json", machine];
    const { code, stdout, stderr } = await call("limactl", args, this.#env, questions);
    if (code === 0) return machinesIn(stdout)[0];
    if (ABSENT.test(stderr)) return undefined;
    throw providerFailed(`limactl list: ${saidBy(stderr)}`, true);
  }

  async inspect(name: string, questions?: Questions): Promise<Found | undefined> {
    const machine = await this.#read(name, "machine");
    const made = machine && (await this.#get(machine, questions));
    return made ? this.#found(name, made) : undefined;
  }

  async #found(name: string, { status }: Machine): Promise<Found> {
    return {
      handle: name,
      labels: JSON.parse((await this.#read(name, "kept")) ?? "{}"),
      running: status === "Running",
      ...((await this.#read(name, "started")) !== undefined && { startedAt: "before" }),
    };
  }

  async list(_label: string, owner: string): Promise<Found[]> {
    const args = ["list", "--format", "json"];
    const { code, stdout, stderr } = await call("limactl", args, this.#env, this.#questions);
    if (code !== 0) throw providerFailed(`limactl list: ${saidBy(stderr)}`, true);
    const prefix = prefixOf(owner);
    const mine = new Map(
      machinesIn(stdout)
        .filter(({ name }) => name.startsWith(prefix))
        .map((machine) => [machine.name, machine]),
    );
    if (mine.size === 0) return [];
    const found: Found[] = [];
    for (const name of await readdirOrNone(this.#folder)) {
      const machine = mine.get((await this.#read(name, "machine")) ?? "");
      if (machine) found.push(await this.#found(name, machine));
    }
    return found;
  }

  async run(handle: string, script: string, args: readonly string[] = []): Promise<Output> {
    const path = await this.#read(handle, "path");
    // i18n-exempt: a shell script
    const inside = path ? `PATH=$1; export PATH; shift\n${script}` : script;
    const words = ["/bin/sh", "-c", inside, "workenv", ...(path ? [path] : []), ...args];
    return this.#inside(await this.#machine(handle), words);
  }

  #inside(machine: string, words: readonly string[], timeout?: number): Promise<Output> {
    const args = ["--log-level=error", "shell", "--tty=false", "--workdir=/", machine, ...words];
    return call("limactl", args, this.#env, undefined, timeout);
  }

  async #machine(name: string): Promise<string> {
    return (await this.#read(name, "machine")) as string;
  }

  async start(handle: string): Promise<void> {
    // Without it Lima would start the machine all the same, many times slower.
    await refuseNoKvm();
    await this.#turn(handle, "start");
  }

  async stop(handle: string): Promise<void> {
    await this.#turn(handle, "stop");
  }

  /** The machine's own programs stay after this one, and no driver's end may end them. */
  async #turn(handle: string, step: "make" | "start" | "stop"): Promise<void> {
    const machine = await this.#machine(handle);
    const labels = JSON.parse((await this.#read(handle, "kept")) ?? "{}") as Record<string, string>;
    const words = ["-c", TURN, "workenv", join(this.#folder, handle), machine, step];
    const { file, args } = this.#launch(labels, "/bin/sh", words);
    const said = this.#file(handle, `turn-${randomUUID()}.log`);
    const log = await open(said, "w", 0o600);
    try {
      const child = spawn(file, args, {
        detached: true,
        // A file and not a pipe, which the machine's programs could hold open.
        stdio: ["ignore", "ignore", log.fd],
        env: this.#env(),
      });
      const code = await new Promise<number>((resolve, reject) => {
        child.once("error", (error) => reject(providerFailed(`limactl: ${error.message}`, false)));
        child.once("exit", (code) => resolve(code ?? 1));
      });
      if (code === 0) return;
      const why = saidBy(await readFile(said, "utf8"));
      if (step === "stop") throw providerFailed(`limactl stop: ${why}`, true);
      const made = (await this.#read(handle, "created")) !== undefined;
      if (made)
        throw providerFailed(`limactl start: ${await this.#whyNotStarted(machine, why)}`, true);
      if (OUTSIDE.test(why)) throw providerFailed(`limactl create: ${why}`, true);
      throw refused("base.vmImage", why);
    } finally {
      await log.close();
      await rm(said, { force: true });
    }
  }

  /** Lima only names the file where the machine's own program says why it ended. */
  async #whyNotStarted(machine: string, why: string): Promise<string> {
    const dir = (await this.#get(machine))?.dir;
    const text = dir && (await readFile(join(dir, "ha.stderr.log"), "utf8").catch(() => ""));
    return (text && saidBy(text)) || why;
  }

  /** Waits until the guest runs a command. */
  async #answers(machine: string): Promise<void> {
    const until = Date.now() + ANSWER_MS;
    while (Date.now() < until) {
      const said = await this.#inside(machine, ["/bin/sh", "-c", ":"], ANSWER_ONCE_MS);
      if (said.code === 0) return;
      if ((await this.#get(machine))?.status !== "Running")
        throw providerFailed("the machine is not running", true);
      await setTimeout(LOOK_MS);
    }
    throw providerFailed("the guest does not answer", true);
  }

  async prepare(handle: string, path: string): Promise<void> {
    await this.#answers(await this.#machine(handle));
    // Here and not at start: a driver can end while its machine boots, and the next finds it running.
    await this.#write(handle, "started", "");
    const { code, stdout, stderr } = await this.run(handle, PREPARE, [path, CLOSE_LOOPBACK]);
    if (code === 3) throw providerFailed(lastLine(stderr), false);
    if (code !== 0) throw refused("workspace.path", lastLine(stderr) || "it cannot be made");
    await this.#write(handle, "path", stdout.trim());
  }

  async remove(handle: string): Promise<void> {
    const machine = await this.#machine(handle);
    for (let turn = 1; ; turn++) {
      const { stderr } = await call("limactl", ["delete", "--force", machine], this.#env);
      if (!(await this.#get(machine))) return;
      // A start that was on its way can have run it in between.
      if (turn === REMOVAL_TURNS) throw providerFailed(`limactl delete: ${saidBy(stderr)}`, true);
      await setTimeout(LOOK_MS);
    }
  }
}

async function refuseNoKvm(): Promise<void> {
  const open = await access(KVM, constants.R_OK | constants.W_OK).then(
    () => true,
    () => false,
  );
  if (!open) throw providerFailed("this account cannot use KVM on this computer", false);
}

/** Whether Lima's answer to `--version` names one this driver works with. */
export function takesVersion(said: string): boolean {
  const [, major, minor] = (/(\d+)\.(\d+)/.exec(said) ?? []).map(Number);
  if (major === undefined || minor === undefined) return false;
  return major === LIMA_FROM[0] ? minor >= LIMA_FROM[1] : major > LIMA_FROM[0];
}

/**
 * Whether a machine of the ledger's folder is still in Lima's own, read without
 * Lima. The record cannot say: it is marked destroyed before the delete, which can fail.
 */
export async function holdsMachines(folder: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const left = await readdirOrNone(env.LIMA_HOME || join(env.HOME || homedir(), ".lima"));
  for (const name of await readdirOrNone(folder)) {
    const machine = await readFile(join(folder, name, "machine"), "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
        throw error;
      },
    );
    if (machine && left.includes(machine)) return true;
  }
  return false;
}

/** The one shape a project can name a guest's disk by: an address, never anything on this computer. */
export function isImage(image: string): boolean {
  return !/\s/.test(image) && URL.parse(image)?.protocol === "https:" && /^https:\/\//i.test(image);
}

/** One machine on each line. */
function machinesIn(text: string): Machine[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Machine);
}

function readdirOrNone(folder: string): Promise<string[]> {
  return readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

/**
 * JSON, which Lima reads as the YAML it is. Plain: Lima then shares no folder
 * and opens no port of the guest on this computer, whatever the person's own
 * settings for their other machines say.
 */
function configOf({ image, arch, cpus, memoryMiB }: NewContainer) {
  return {
    vmType: "qemu",
    plain: true,
    arch: ARCHES[arch],
    images: [{ location: image, arch: ARCHES[arch] }],
    cpus,
    memory: `${memoryMiB}MiB`,
    disk: DISK,
    mounts: [],
    portForwards: [],
    containerd: { system: false, user: false },
    hostResolver: { enabled: false },
    propagateProxyEnv: false,
    video: { display: "none" },
    ssh: { loadDotSSHPubKeys: false, forwardAgent: false },
    provision: [{ mode: "system", script: BOOT }],
  };
}
