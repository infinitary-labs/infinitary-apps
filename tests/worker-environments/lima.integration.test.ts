import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContainerDriver, OWNER } from "../../worker-environments/drivers/container/driver.ts";
import { FileLedger } from "../../worker-environments/drivers/container/ledger.ts";
import { Questions } from "../../worker-environments/drivers/container/runtimes.ts";
import { holdsMachines, Lima } from "../../worker-environments/drivers/lima/lima.ts";
import { EnvironmentError, type EnvironmentSpec } from "../../worker-environments/lib/protocol.ts";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * Intent, INF-25099's goal: "a project can give each task its own local virtual
 * machine" on Linux, as "one more driver of the worker environments that
 * exist", with the "same clean-up": a driver touches only its own owner's
 * machines (worker-environments/README.md).
 *
 * The real driver over a `limactl` whose machines are folders and whose guests
 * are this computer. Its answers are Lima 2.3.2's own, as read from it. The
 * kit holds the rest against real guests.
 */

const kvm = vi.hoisted(() => ({ open: true }));
// No test may depend on whether the computer that runs it offers KVM.
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const access: typeof real.access = async (path, mode) => {
    if (path !== "/dev/kvm") return real.access(path, mode);
    if (!kvm.open) throw new Error("no KVM");
  };
  return { ...real, access };
});

const LIMACTL = `#!/bin/sh
machines=$FAKE_LIMA/machines
while :; do case $1 in --tty=* | --log-level=*) shift ;; *) break ;; esac; done
verb=$1
shift
echo "$verb $*" >>"$FAKE_LIMA/asked"
if [ -e "$FAKE_LIMA/silent-$verb" ]; then
  echo $$ >"$FAKE_LIMA/silent-$verb"
  sleep 600
fi
say() { printf '{"name":"%s","status":"%s","dir":"%s"}\\n' "$1" "$(cat "$machines/$1/state")" "$machines/$1"; }
case $verb in
  --version) cat "$FAKE_LIMA/version" ;;
  create)
    if [ -e "$FAKE_LIMA/no-image" ]; then
      echo 'time="2026-12-31T00:00:00Z" level=fatal msg="failed to download \\"https://example.com/disk.img\\": expected status 200, got 404"' >&2
      exit 1
    fi
    mkdir "$machines/$2" || exit 1
    cp "$3" "$machines/$2/lima.yaml"
    echo Stopped >"$machines/$2/state"
    ;;
  list)
    [ "$1" = --format ] && format=$2 && shift 2
    if [ -n "$1" ] && [ ! -d "$machines/$1" ]; then
      echo 'time="2026-12-31T00:00:00Z" level=fatal msg="unmatched instances"' >&2
      exit 1
    fi
    if [ "$format" != json ]; then cat "$machines/$1/state"; exit; fi
    if [ -n "$1" ]; then say "$1"; exit; fi
    for one in "$machines"/*; do [ ! -d "$one" ] || say "\${one##*/}"; done
    ;;
  start) echo Running >"$machines/$1/state" ;;
  stop)
    for one in "$@"; do :; done
    [ "$1" = --force ] || [ "$(cat "$machines/$one/state")" = Running ] || exit 1
    echo Stopped >"$machines/$one/state"
    ;;
  delete)
    [ ! -e "$FAKE_LIMA/deletes-nothing" ] || exit 1
    rm -rf "$machines/$2"
    ;;
  shell)
    while :; do case $1 in --*) shift ;; *) break ;; esac; done
    [ "$(cat "$machines/$1/state" 2>/dev/null)" = Running ] || exit 255
    [ ! -e "$FAKE_LIMA/booting" ] || exit 255
    shift
    SHELL=$FAKE_LIMA/bin/person-shell exec "$@"
    ;;
esac
`;

/** The guest's own network: closed by the rules, unless they do not hold. Never this computer's. */
const IP = `#!/bin/sh
family=4
[ "$1" != -6 ] || { family=6; shift; }
rules=$FAKE_LIMA/rules-$family
case "$*" in
  "route get"*) [ ! -e "$FAKE_LIMA/no-route-$family" ] && { [ ! -s "$rules" ] || [ -e "$FAKE_LIMA/rules-do-not-hold" ]; } ;;
  "rule add"*)
    [ ! -e "$FAKE_LIMA/takes-no-rule-$family" ] || exit 2
    pref=$4
    shift 4
    printf '%s:\\tfrom all %s\\n' "$pref" "$*" >>"$rules"
    ;;
  rule) cat "$rules" ;;
esac
`;
const SUDO = `#!/bin/sh
shift
exec "$@"
`;
const SYNC = `#!/bin/sh
cat "$FAKE_LIMA"/machines/*/state >>"$FAKE_LIMA/written-out"
`;
const PERSON_SHELL = `#!/bin/sh
echo "$PATH"
`;
/** For a Mac, which has neither program. */
const TIMEOUT = `#!/bin/sh
shift
exec "$@"
`;
const FLOCK = `#!/usr/bin/perl
use Fcntl ":flock";
open(my $held, ">&=", $ARGV[0]) or exit 1;
flock($held, LOCK_EX) or exit 1;
`;

let root: string;
let driver: ContainerDriver;

const machines = () => readdirSync(join(root, "machines"));
const states = () =>
  machines().map((one) => readFileSync(join(root, "machines", one, "state"), "utf8").trim());
const set = (name: string, on = true) =>
  on ? writeFileSync(join(root, name), "") : rmSync(join(root, name));
const spec = (owner: string, more: Partial<EnvironmentSpec> = {}): EnvironmentSpec => ({
  base: { vmImage: "https://example.com/disk.img" },
  network: { egress: "open" },
  workspace: { mode: "inside", path: join(root, "a workspace") },
  labels: { owner },
  ...more,
});
const refusal = (asked: Promise<unknown>) =>
  asked.then(
    () => undefined,
    (error: unknown) => {
      if (!(error instanceof EnvironmentError)) throw error;
      return error.failure;
    },
  );
const driven = (
  ...more: ConstructorParameters<typeof Lima> extends [unknown, unknown, ...infer M] ? M : never
) => {
  const records = join(root, "records");
  return new ContainerDriver(new Lima(records, OWNER, ...more), new FileLedger(records));
};

beforeEach(() => {
  kvm.open = true;
  root = scratchDir("lima-");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "machines"));
  const programs = {
    limactl: LIMACTL,
    ip: IP,
    sudo: SUDO,
    sync: SYNC,
    "person-shell": PERSON_SHELL,
  };
  const all =
    process.platform === "linux" ? programs : { ...programs, flock: FLOCK, timeout: TIMEOUT };
  for (const [name, text] of Object.entries(all))
    writeFileSync(join(root, "bin", name), text, { mode: 0o755 });
  writeFileSync(join(root, "version"), "limactl version 2.3.2\n");
  vi.stubEnv("FAKE_LIMA", root);
  vi.stubEnv("PATH", `${join(root, "bin")}${delimiter}${process.env.PATH}`);
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  driver = driven();
});

afterEach(async () => {
  for (const owner of ["mine", "theirs"])
    for (const { id } of await driver.list(owner)) await driver.destroy(id, owner);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform === "win32")("the Lima driver", () => {
  it("lists, stops and removes only its own owner's machines, for every mix of owners", async () => {
    const own = join(root, "machines", "a-persons-own");
    mkdirSync(own);
    writeFileSync(join(own, "state"), "Running\n");
    // Each of two machines is mine or theirs, and each owner asks for each.
    for (const owners of [
      ["mine", "mine"],
      ["mine", "theirs"],
      ["theirs", "mine"],
      ["theirs", "theirs"],
    ] as const) {
      const ids = owners.map((owner, index) => `${owners.join("-")}-${index}-${owner}`);
      for (const [index, id] of ids.entries())
        await driver.create(id, spec(owners[index] as string));
      for (const asker of ["mine", "theirs"]) {
        const held = ids.filter((_, index) => owners[index] === asker);
        expect((await driver.list(asker)).map(({ id }) => id).sort()).toEqual(held);
        for (const id of ids.filter((one) => !held.includes(one))) {
          expect(await refusal(driver.destroy(id, asker))).toMatchObject({ field: "owner" });
          expect(await refusal(driver.start(id, asker))).toMatchObject({ field: "owner" });
        }
      }
      expect(machines()).toHaveLength(3);
      // Lima keeps no labels, so an owner's machines are known by their names alone.
      const named = machines().filter((name) => name !== "a-persons-own");
      expect(new Set(named.map((name) => name.split("-")[1])).size).toBe(new Set(owners).size);
      for (const [index, id] of ids.entries()) await driver.destroy(id, owners[index] as string);
      expect(machines()).toEqual(["a-persons-own"]);
      expect(states()).toEqual(["Running"]);
    }
  }, 60_000);

  it("gives Lima only an https address, and never a file or a template of this computer", async () => {
    const refused = ["template://docker", "/home/person/disk.img", "file:///disk.img", "ubuntu"];
    for (const [index, vmImage] of refused.entries())
      expect(
        // A refused id is retired, so each has its own.
        await refusal(driver.create(`refused-${index}`, spec("mine", { base: { vmImage } }))),
        vmImage,
      ).toMatchObject({ kind: "spec", field: "base.vmImage" });
    expect(readFileSync(join(root, "asked"), "utf8")).not.toContain("create");
  });

  it("shares no folder and opens no port, and makes the machine the size asked", async () => {
    await driver.create("one", spec("mine", { resources: { cpus: 3, memoryMiB: 2048 } }));
    const [name = ""] = machines();
    const said = JSON.parse(readFileSync(join(root, "machines", name, "lima.yaml"), "utf8"));
    expect(said).toMatchObject({
      plain: true,
      mounts: [],
      portForwards: [],
      cpus: 3,
      memory: "2048MiB",
    });
  });

  it("opens no machine whose network still reaches this computer's own ports", async () => {
    set("rules-do-not-hold");
    expect(await refusal(driver.create("one", spec("mine")))).toMatchObject({
      kind: "provider",
      message: expect.stringContaining("this computer's own ports"),
    });
    set("rules-do-not-hold", false);
    expect(await driver.create("one", spec("mine"))).toMatchObject({ state: "ready" });
  });

  it("counts no address as closed for want of a route, which the guest can learn later", async () => {
    for (const family of [4, 6]) set(`no-route-${family}`);
    await driver.create("one", spec("mine"));
    expect(readFileSync(join(root, "rules-4"), "utf8")).toMatch(/to 192\.168\.5\.0\/24 prohibit/);
    expect(readFileSync(join(root, "rules-6"), "utf8")).toMatch(/to fec0::\/64 prohibit/);
    for (const family of existsSync("/proc/net/if_inet6") ? [4, 6] : [4]) {
      rmSync(join(root, `rules-${family}`));
      set(`takes-no-rule-${family}`);
      expect(await refusal(driver.create(`two-${family}`, spec("mine")))).toMatchObject({
        message: expect.stringContaining("this computer's own ports"),
      });
      set(`takes-no-rule-${family}`, false);
    }
  });

  it("asks for KVM only to make or start a machine, and destroys one without it", async () => {
    await driver.create("one", spec("mine"));
    kvm.open = false;
    // As after the app's restart.
    const again = driven();
    expect(await again.initialize()).toMatchObject({ isolation: "vm" });
    expect(await refusal(again.create("two", spec("mine")))).toMatchObject({
      message: expect.stringContaining("KVM"),
    });
    expect(machines()).toHaveLength(1);
    await again.destroy("one", "mine");
    expect(machines()).toEqual([]);
  });

  it("counts a machine as there until its delete went through, though it is marked before", async () => {
    await driver.create("one", spec("mine"));
    const held = () => holdsMachines(join(root, "records"), { LIMA_HOME: join(root, "machines") });
    set("deletes-nothing");
    expect(await refusal(driver.destroy("one", "mine"))).toMatchObject({ retry: true });
    expect(await refusal(driver.list("mine"))).toMatchObject({ retry: true });
    expect(await held()).toBe(true);
    set("deletes-nothing", false);
    expect(await driver.list("mine")).toEqual([]);
    expect(await held()).toBe(false);
  }, 60_000);

  // A hosted Linux runner's real guest, cut off right after its first boot, had empty SSH keys.
  it("says a machine is ready only once what its first boot wrote is on its disk", async () => {
    await driver.create("one", spec("mine"));
    expect(readdirSync(root)).toContain("written-out");
  });

  // INF-24289: "Files stay when a container stops". Lima cuts off a guest that is slow to turn itself off.
  it("writes out what a guest holds in memory before it stops the machine, and starts it again", async () => {
    const { capabilities } = await driver.initialize();
    expect(capabilities.methods).toContain("environment/stop");
    await driver.create("one", spec("mine"));
    rmSync(join(root, "written-out"));
    const stopped = await Promise.all([1, 2].map(() => driver.stop("one", "mine")));
    expect(stopped).toMatchObject([{ state: "stopped" }, { state: "stopped" }]);
    expect(readFileSync(join(root, "written-out"), "utf8")).toBe("Running\n");
    expect(states()).toEqual(["Stopped"]);
    expect(await driver.stop("one", "mine")).toMatchObject({ state: "stopped" });
    expect(await driver.start("one", "mine")).toMatchObject({ state: "ready" });
  });

  it("leaves a machine running whose guest could not write out its files", async () => {
    await driver.create("one", spec("mine"));
    set("booting");
    expect(await refusal(driver.stop("one", "mine"))).toMatchObject({
      retry: true,
      message: expect.stringContaining("did not write out its files"),
    });
    expect(states()).toEqual(["Running"]);
  });

  it("makes a machine again whose making was cut short, and says what was wrong with its disk", async () => {
    await driver.create("one", spec("mine"));
    // What a driver killed while Lima made the machine leaves: the machine, and no word that it is whole.
    const [name = ""] = machines();
    writeFileSync(join(root, "machines", name, "state"), "Broken\n");
    writeFileSync(join(root, "machines", name, "half"), "");
    rmSync(join(root, "records"), { recursive: true });
    expect(await driver.create("one", spec("mine"))).toMatchObject({ state: "ready" });
    expect(machines()).toEqual([name]);
    expect(readdirSync(join(root, "machines", name))).not.toContain("half");
    set("no-image");
    expect(await refusal(driver.create("two", spec("mine")))).toMatchObject({
      field: "base.vmImage",
      message: expect.stringContaining("got 404"),
    });
    expect(machines()).toHaveLength(1);
  });

  // The Tart driver's own rule (tart.integration.test.ts): a task whose only copy is inside needs a true state.
  it.each(["runs on", "stops with the computer"])(
    "tells a stopped machine from a ready one after a driver that ended while it first booted, and the machine %s",
    async (then) => {
      const restart = () => {
        for (const one of machines())
          writeFileSync(join(root, "machines", one, "state"), "Stopped\n");
      };
      // Else the guest can answer before the driver's next look, which then ends too late.
      set("booting");
      const cut = driven(() => {
        if (states().includes("Running")) throw new Error("this driver has ended");
        return process.env;
      });
      await expect(cut.create("one", spec("mine"))).rejects.toThrow("this driver has ended");
      expect(states()).toEqual(["Running"]);
      if (then !== "runs on") restart();
      set("booting", false);
      expect(await driver.get("one")).toMatchObject({ state: "creating" });
      expect(await driver.create("one", spec("mine"))).toMatchObject({ state: "ready" });
      restart();
      expect(await driver.get("one")).toMatchObject({ state: "stopped" });
      expect(await driver.start("one", "mine")).toMatchObject({ state: "ready" });
    },
  );

  // Lima 2.0.3 exits 0 for a command sent to a stopped machine, and runs nothing.
  it("refuses a Lima from before 2.1 for good, which a person has to replace", async () => {
    for (const version of ["1.2.1", "2.0.3", "2.1.0", "3.0.0"]) {
      writeFileSync(join(root, "version"), `limactl version ${version}\n`);
      const said = await refusal(new Lima(root, OWNER).host());
      if (version < "2.1") expect(said, version).toMatchObject({ retry: false });
      else expect(said, version).toBeUndefined();
    }
  });

  // INF-20896: no such process outlives the app.
  it("ends a question when the app quits, though limactl list never answers", async () => {
    await driver.create("one", spec("mine"));
    const questions = new Questions();
    const said = join(root, "silent-list");
    writeFileSync(said, "");
    const answer = refusal(driven(() => process.env, questions).list("mine"));
    const asked = () => Number(readFileSync(said, "utf8"));
    await vi.waitFor(() => expect(asked()).toBeGreaterThan(0), { timeout: 10_000 });
    const program = asked();
    await questions.end();
    expect(await answer).toMatchObject({ retry: true, message: expect.stringMatching(/ended/) });
    expect(() => process.kill(program, 0)).toThrow("ESRCH");
    rmSync(said);
  }, 20_000);
});
