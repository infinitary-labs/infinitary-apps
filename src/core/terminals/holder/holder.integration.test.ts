import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readyNodePty } from "../../../../scripts/ready-node-pty";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { posixBirthOf, runIdentity } from "../../helper/runHolder";
import { ShellGroups } from "../../placed/shellGroups";
import { PersonTerminals } from "../personTerminals";
import { HeldShells, stopHolders } from "./heldShells";
import { holdTerminals } from "./holder";
import { HOLDER_PROTOCOL, SERVICE_HOLDERS } from "./holderLine";

const CALLER = join(__dirname, "../../../../tests/helpers/holderCaller.mjs");

// Real shells behind the real holder and its real loopback link, in this
// program: what a program of its own adds is the journeys' to see
// (tests/e2e/open-terminal.spec.ts).

beforeAll(() => readyNodePty());

const SIZE = { cols: 80, rows: 10 };
const ends: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});

/** A computer's data folder, and the services that come and go on it. */
function computer(options: Partial<Parameters<typeof holdTerminals>[0]> = {}) {
  const dataDir = scratchDir("infinitary-holder-");
  const folder = join(dataDir, SERVICE_HOLDERS);
  const holding: Promise<void>[] = [];
  const crew = new ShellGroups();
  ends.push(() => stopHolders(dataDir).then(() => Promise.all(holding)));
  return {
    dataDir,
    folder,
    holding,
    crew,
    records: () => {
      try {
        return readdirSync(folder);
      } catch {
        return [];
      }
    },
    service(build = "1.0.0") {
      const shells = new HeldShells(
        folder,
        {
          build,
          start: async (at, id) => {
            holding.push(holdTerminals({ folder: at, id, build, ...options }));
          },
        },
        crew,
      );
      const person = new PersonTerminals(shells, {
        off: () => false,
        env: () => ({ SHELL: "/bin/sh", PATH: "/usr/bin:/bin", HOME: homedir(), PS1: "" }),
      });
      const open = (run: string) => person.open({ run, folder: homedir(), ...SIZE });
      const shown = async (run: string) => {
        const read = await shells.read({ run, after: 0, waitMs: 0, ...SIZE });
        return read.state === "gone" ? "gone" : read.data;
      };
      return { shells, person, open, shown };
    },
  };
}

describe("the terminals' holder", () => {
  it("keeps a shell, its lines and its end through restarts and an update of its service", async () => {
    const at = computer();
    const first = at.service();
    expect(await first.open("run")).toMatchObject({ opened: true });
    await first.shells.type("run", "kept=yes; echo before-$kept\n");
    await expect.poll(() => first.shown("run")).toContain("before-yes");
    first.person.dispose();
    await first.shells.dispose({ ends: false });

    const next = at.service("2.0.0");
    await next.person.ready;
    expect(next.person.list()).toMatchObject([{ run: "run", shell: "sh" }]);
    expect(await next.shown("run")).toContain("before-yes");
    await next.shells.type("run", "echo after-$kept\n");
    await expect.poll(() => next.shown("run")).toContain("after-yes");
    // The updated app opens its own beside it, from its own version.
    expect(await next.open("newer")).toMatchObject({ opened: true });
    expect(at.records()).toHaveLength(2);

    await next.shells.type("run", "sleep 0.3; exit 7\n");
    next.person.dispose();
    await next.shells.dispose({ ends: false });
    await new Promise((later) => setTimeout(later, 600));
    const last = at.service("2.0.0");
    expect(await last.person.closed("run")).toEqual({ how: "exited", exit: 7 });
    expect(last.person.list().map(({ run }) => run)).toEqual(["newer"]);
  });

  it("keeps its record and its link to this account alone, and says nothing to who cannot prove it", async () => {
    const at = computer();
    const service = at.service();
    await service.open("run");
    const [name = ""] = at.records();
    expect(statSync(at.folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(at.folder, name)).mode & 0o777).toBe(0o600);
    const record = JSON.parse(readFileSync(join(at.folder, name), "utf8"));
    await service.shells.type("run", "secret=shown\n");
    expect(readFileSync(join(at.folder, name), "utf8")).not.toContain("shown");

    // Asks from a program that did not read the key close its connection unanswered.
    const heard = await new Promise<string>((resolve) => {
      let said = "";
      const socket = connect(record.port, "127.0.0.1", () => {
        socket.write(`${JSON.stringify({ nonce: "mine", proof: "guessed" })}\n`);
        socket.write(`${JSON.stringify({ ask: 1, what: "list" })}\n`);
      });
      socket.on("data", (data) => {
        said += data;
      });
      socket.on("error", () => {});
      socket.on("close", () => resolve(said));
    });
    expect(heard.trim().split("\n")).toHaveLength(1);
    expect(Object.keys(JSON.parse(heard))).toEqual(["nonce"]);
  });

  it("refuses the crew's programs that read its key, also one left running while no service is here", async () => {
    const at = computer();
    const service = at.service();
    await service.open("run");
    const record = join(at.folder, at.records()[0] ?? "");
    /** What a program of its own, in a process group of its own, hears with the key. */
    const asks = (started?: (pid: number) => void) =>
      new Promise<number>((resolve) => {
        const wait = spawn(
          "/bin/sh",
          ["-c", `read go; "$0" "$1" "$2"`, process.execPath, CALLER, record],
          {
            detached: true,
            stdio: ["pipe", "pipe", "inherit"],
          },
        );
        let heard = "";
        wait.stdout.on("data", (data) => {
          heard += data;
        });
        wait.on("close", () => resolve(heard.trim().split("\n").length));
        started?.(wait.pid as number);
        setTimeout(() => wait.stdin.end("go\n"), 200);
      });
    // This program is the service, so what it starts is its crew's: it hears no proof and no answer.
    expect(await asks()).toBe(1);

    let task: (() => void) | undefined;
    const left = asks((pid) => {
      task = at.crew.add(pid, "task");
    });
    await service.shells.dispose({ ends: false });
    expect(await left).toBe(1);
    task?.();
    // One that is neither hears both, as the next service does.
    expect(await asks()).toBe(3);
    const next = at.service();
    await next.person.ready;
    expect(next.person.list().map(({ run }) => run)).toEqual(["run"]);
  });

  it("waits out a slow reading of who connected, rather than lose what runs", async () => {
    let readings = 0;
    const at = computer({
      caller: async () => {
        if (++readings === 1) await new Promise((read) => setTimeout(read, 6000));
        return { status: "checked", crew: false };
      },
    });
    const service = at.service();
    await service.open("run");
    at.crew.add(process.pid, "task");
    await service.shells.dispose({ ends: false });
    const next = at.service();
    await next.person.ready;
    expect(next.person.list().map(({ run }) => run)).toEqual(["run"]);
    expect(readings).toBe(1);
  }, 20_000);

  it.skipIf(process.platform === "win32")(
    "ends a holder it cannot speak to by its own program, as the computer is removed and as a start finds it",
    async () => {
      const at = computer();
      mkdirSync(at.folder, { recursive: true });
      const other = (id: string, script: string) => {
        const program = spawn("/bin/sh", ["-c", script], { stdio: "ignore" });
        const pid = program.pid as number;
        ends.push(async () => program.kill("SIGKILL"));
        const gone = new Promise((resolve) => program.once("exit", resolve));
        writeFileSync(
          join(at.folder, `${id}.json`),
          JSON.stringify({
            protocol: HOLDER_PROTOCOL + 1,
            build: "9.0.0",
            pid,
            birth: posixBirthOf(pid),
            port: 1,
            key: "k".repeat(43),
            program: "x",
          }),
        );
        return { gone, runs: () => runIdentity(pid) };
      };
      const removed = other("0badcafe", "exec sleep 60");
      await stopHolders(at.dataDir);
      await removed.gone;
      const found = other("0badcafe", "exec sleep 60");
      // Another program that took the number of a holder that is gone is none of it.
      writeFileSync(
        join(at.folder, "deadbeef.json"),
        JSON.stringify({
          ...JSON.parse(readFileSync(join(at.folder, "0badcafe.json"), "utf8")),
          pid: process.ppid,
          birth: "mac:1.1",
        }),
      );
      await at.service().shells.adopted();
      await found.gone;
      expect(at.records()).toEqual([]);
    },
  );

  it("waits for a copy of the app that takes longer than a holder's own start may", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const at = computer();
      const shells = new HeldShells(at.folder, {
        build: "1.0.0",
        start: async (folder, id) => {
          vi.setSystemTime(Date.now() + 10 * 60_000);
          at.holding.push(holdTerminals({ folder, id, build: "1.0.0" }));
        },
      });
      const person = new PersonTerminals(shells, { off: () => false });
      expect(await person.open({ run: "run", folder: homedir(), ...SIZE })).toMatchObject({
        opened: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a program that took a dead holder's port nothing to type into", async () => {
    const at = computer();
    const said: string[] = [];
    const sockets: Socket[] = [];
    const impostor = createServer((socket) => {
      sockets.push(socket);
      socket.on("data", (data) => said.push(String(data)));
      socket.on("error", () => {});
      socket.write(`${JSON.stringify({ nonce: "n" })}\n${JSON.stringify({ proof: "guessed" })}\n`);
    });
    await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
    ends.push(async () => impostor.close());
    mkdirSync(at.folder, { recursive: true });
    const key = "k".repeat(43);
    const { port } = impostor.address() as { port: number };
    writeFileSync(
      join(at.folder, "0badcafe.json"),
      JSON.stringify({
        protocol: HOLDER_PROTOCOL,
        build: "1.0.0",
        pid: process.pid,
        port,
        key,
        program: "x",
      }),
    );
    const service = at.service();
    expect(await service.open("run")).toMatchObject({ opened: true });
    await service.shells.type("run", "typed\n");
    expect(said.join("")).not.toContain(key);
    expect(said).toHaveLength(1);
    expect(Object.keys(JSON.parse(said[0] ?? ""))).toEqual(["nonce", "proof", "pid"]);
  });

  it("ends its shells and goes once no service came back, or once nothing runs in it", async () => {
    const at = computer({ leaveMs: 600 });
    const service = at.service();
    await service.open("run");
    await service.shells.type("run", "echo pid=$$\n");
    await expect.poll(() => service.shown("run")).toMatch(/pid=\d+/);
    const pid = Number(/pid=(\d+)/.exec(await service.shown("run"))?.[1]);
    await service.shells.dispose({ ends: false });
    await Promise.all(at.holding);
    expect(at.records()).toEqual([]);
    expect(() => process.kill(pid, 0)).toThrow();

    const again = at.service();
    await again.open("other");
    await again.shells.type("other", "exit\n");
    await Promise.all(at.holding);
    expect(at.records()).toEqual([]);
  });
});
