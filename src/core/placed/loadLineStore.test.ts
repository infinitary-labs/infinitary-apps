import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import type { Held } from "./loadRunCalls";
import { type ProcessReading, processesFromPs } from "./processResources";

// Recorded Mac process metadata and reading, as in loadLine.test.ts.
const identities =
  processesFromPs(`  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026
  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026
`) ?? [];
const reading: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 0 },
  memory: {
    totalBytes: 24 * 1024 ** 3,
    freeBytes: 16 * 1024 ** 3,
    availableBytes: 16 * 1024 ** 3,
    memoryPressure: "normal",
  },
};
const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});
function rowAt(rows: ProcessReading[], index: number): ProcessReading {
  const row = rows[index];
  if (!row) throw new Error("The recorded process identity is missing");
  return row;
}
// Issue #1536: one failed save of the holds refused every later run until a restart.
describe("a line whose holds could not be saved (#1536)", () => {
  const demand = { cpu: 2, memoryBytes: 512 * 1024 ** 2 };
  const idle = { ...reading, cpu: { ...reading.cpu, idleFraction: 0.9 } };

  /** A line holding nothing yet, whose store a folder in the saved file's place breaks. */
  function store() {
    const dir = scratchDir("store-recovers-");
    const stateFile = join(dir, "holds.json");
    const kept = join(dir, "kept.json");
    const rows = identities.map((row) => ({ ...row }));
    const line = new LoadLine({ stateFile, processes: async () => rows, groupExists: () => true });
    lines.push(line);
    line.observe(idle, rows);
    let broken = false;
    return {
      line,
      first: rowAt(rows, 0),
      second: rowAt(rows, 1),
      stateFile,
      claim: (pid: number) => line.forTask("store").claim({ pid, demand }),
      /** The holds last saved, which the broken store keeps aside. */
      saved: (): Held[] => {
        const file = broken ? kept : stateFile;
        return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
      },
      broken: () => broken,
      /** A real failed atomic replacement, confined to this disposable store. */
      break: () => {
        if (broken) return;
        if (existsSync(stateFile)) renameSync(stateFile, kept);
        mkdirSync(stateFile);
        broken = true;
      },
      repair: () => {
        if (!broken) return;
        rmdirSync(stateFile);
        if (existsSync(kept)) renameSync(kept, stateFile);
        broken = false;
      },
    };
  }

  it("saves on the next pass once the store works again and admits the next run", async () => {
    const f = store();
    expect((await f.claim(f.first.pid)).state).toBe("running");
    f.break();
    // The first run ended, and the pass that releases it cannot save.
    f.line.observe(idle, [f.second]);
    await expect(f.claim(f.second.pid)).rejects.toThrow("holds could not be kept");
    f.repair();
    f.line.observe(idle, [f.second]);
    expect(f.saved()).toEqual([]);
    expect((await f.claim(f.second.pid)).state).toBe("running");
    expect(f.saved().map((held) => held.pid)).toEqual([f.second.pid]);
  });

  it("names the failed save's error code in its refusal", async () => {
    const f = store();
    await f.claim(f.first.pid);
    f.break();
    f.line.observe(idle, [f.second]);
    // Any code: replacing a folder fails with another one on Windows.
    await expect(f.claim(f.second.pid)).rejects.toThrow(
      /^The computer's load holds could not be kept \([A-Z]+\); nothing started\.$/,
    );
  });

  // Bounded check: a run is told to start only once its hold is saved, and a
  // repaired store is enough for the line to take runs again.
  it("in every order of up to 4 steps, starts only saved runs and takes runs again once repaired", async () => {
    type Store = ReturnType<typeof store>;
    const start = async (f: Store, pid: number) => {
      const answer = await f.claim(pid).catch((error: Error) => error);
      if (answer instanceof Error) {
        expect(f.broken(), answer.message).toBe(true);
        return;
      }
      if (answer.state === "running")
        expect(f.saved().find((held) => held.pid === pid)?.state).toBe("running");
    };
    const steps: Record<string, (f: Store) => unknown> = {
      break: (f) => f.break(),
      repair: (f) => f.repair(),
      // A pass that finds the first run ended, so it has a release to save.
      pass: (f) => f.line.observe(idle, [f.second]),
      reconsider: (f) => f.line.reconsider(),
      claimFirst: (f) => start(f, f.first.pid),
      claimSecond: (f) => start(f, f.second.pid),
    };
    let orders: string[][] = [[]];
    for (let length = 1; length <= 4; length++)
      orders = orders.flatMap((order) => Object.keys(steps).map((step) => [...order, step]));
    for (const order of orders) {
      const f = store();
      await f.claim(f.first.pid);
      for (const step of order) await steps[step]?.(f);
      f.repair();
      await expect(f.claim(f.second.pid), order.join(" ")).resolves.toBeDefined();
      f.line.dispose();
    }
    // Every order writes real files, which a loaded or Windows runner does slowly.
  }, 60_000);

  // docs/heavy-runs.md: the line refuses admissions when its saved state cannot be read.
  it("stays refused on unreadable saved holds and never overwrites them, in every order of up to 3 calls", async () => {
    const calls: Record<string, (line: LoadLine, pid: number) => unknown> = {
      pass: (line) => line.observe(idle, identities),
      reconsider: (line) => line.reconsider(),
      claim: (line, pid) => line.forTask("store").claim({ pid, demand }),
      groups: (line) => line.forTask("store").groups(),
      places: (line) => line.takePlaces([{ id: "moved", taskId: "store", demand, waitedMs: 0 }]),
    };
    let orders: string[][] = [[]];
    for (let length = 1; length <= 3; length++)
      orders = orders.flatMap((order) => Object.keys(calls).map((call) => [...order, call]));
    // A cut-off write, another shape and an empty file.
    for (const text of ['[{"id":"not a hold"', '{"holds":[]}', ""]) {
      const stateFile = join(scratchDir("store-unreadable-"), "holds.json");
      writeFileSync(stateFile, text);
      for (const order of orders) {
        const line = new LoadLine({ stateFile, processes: async () => identities });
        for (const call of order)
          try {
            await calls[call]?.(line, rowAt(identities, 0).pid);
          } catch {
            // Refusing is what an unreadable store should do.
          }
        await expect(
          line.forTask("store").claim({ pid: rowAt(identities, 0).pid, demand }),
          order.join(" "),
        ).rejects.toThrow("holds could not be kept");
        expect(readFileSync(stateFile, "utf8"), order.join(" ")).toBe(text);
        expect(existsSync(`${stateFile}.new`)).toBe(false);
        line.dispose();
      }
    }
  });
});
