import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readyNodePty } from "../../../../scripts/ready-node-pty";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { PersonTerminals } from "../personTerminals";
import { HeldShells, stopHolders } from "./heldShells";
import { holdTerminals } from "./holder";
import { HOLDER_PROTOCOL, SERVICE_HOLDERS } from "./holderLine";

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
function computer(leaveMs?: number) {
  const dataDir = scratchDir("infinitary-holder-");
  const folder = join(dataDir, SERVICE_HOLDERS);
  const holding: Promise<void>[] = [];
  ends.push(() => stopHolders(dataDir).then(() => Promise.all(holding)));
  return {
    dataDir,
    folder,
    holding,
    records: () => {
      try {
        return readdirSync(folder);
      } catch {
        return [];
      }
    },
    service(build = "1.0.0") {
      const shells = new HeldShells(folder, {
        build,
        start: async (at, id) => {
          holding.push(holdTerminals({ folder: at, id, build, ...(leaveMs ? { leaveMs } : {}) }));
        },
      });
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
    expect(Object.keys(JSON.parse(said[0] ?? ""))).toEqual(["nonce", "proof"]);
  });

  it("ends its shells and goes once no service came back, or once nothing runs in it", async () => {
    const at = computer(600);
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
