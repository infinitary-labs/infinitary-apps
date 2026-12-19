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
  function store(options: { priority?: () => number } = {}) {
    const dir = scratchDir("store-recovers-");
    const stateFile = join(dir, "holds.json");
    const kept = join(dir, "kept.json");
    const rows = identities.map((row) => ({ ...row }));
    const line = new LoadLine({
      ...options,
      stateFile,
      processes: async () => rows,
      groupExists: () => true,
    });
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

  it("refuses after a claim's own failed save until the store works again", async () => {
    const f = store();
    await f.claim(f.first.pid);
    f.break();
    await expect(f.claim(f.second.pid)).rejects.toThrow();
    // The first run's claim writes nothing, so only the recorded failure refuses it.
    await expect(f.claim(f.first.pid)).rejects.toThrow("holds could not be kept");
    f.repair();
    expect((await f.claim(f.first.pid)).state).toBe("running");
  });

  // The approved fix recovers failed saves only: any other pass failure still stops the line.
  it("stays stopped after a pass fails for another reason, though the store works", async () => {
    let failing = false;
    const f = store({
      priority: () => {
        if (failing) throw new Error("The task record is busy.");
        return 2;
      },
    });
    await f.claim(f.first.pid);
    failing = true;
    f.line.reconsider();
    failing = false;
    f.line.reconsider();
    await expect(f.claim(f.first.pid)).rejects.toThrow("holds could not be kept");
  });

  // docs/heavy-runs.md, "A task that moves": the home drops a place once a line answers it has it.
  it("answers that it has a moved run's place only once the run's new order is saved", async () => {
    const f = store();
    await f.claim(f.first.pid);
    // Too big to start beside the first run, so it waits.
    const big = { cpu: 12, memoryBytes: demand.memoryBytes };
    await f.line.forTask("moved").claim({ pid: f.second.pid, demand: big });
    const places = [{ id: "place", taskId: "moved", demand: big, waitedMs: 60_000 }];
    const joined = () => f.saved().find((held) => held.taskId === "moved")?.joined ?? 0;
    const before = joined();
    f.break();
    expect(f.line.takePlaces(places)).toEqual([]);
    f.repair();
    f.line.reconsider();
    expect(joined()).toBe(before);
    expect(f.line.takePlaces(places)).toEqual(["place"]);
    expect(joined()).toBeLessThan(before);
  });

  // Bounded check: a run is told to start only once its hold is saved, and a
  // repaired store is enough for the line to take runs again.
  it("starts only saved runs, and after each order of 4 steps takes runs again once repaired", async () => {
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
      // Both runs fit this computer together, so a line that takes runs again starts it.
      expect((await f.claim(f.second.pid)).state, order.join(" ")).toBe("running");
      expect(f.saved().find((held) => held.pid === f.second.pid)?.state).toBe("running");
      f.line.dispose();
    }
    // Every order writes real files, which a loaded or Windows runner does slowly.
  }, 60_000);

  // docs/heavy-runs.md: the line refuses admissions when its saved state cannot be read.
  it("stays refused on unreadable saved holds and never overwrites them, after each call of every 3-call order", async () => {
    const calls: Record<string, (line: LoadLine, pid: number) => unknown> = {
      pass: (line) => line.observe(idle, identities),
      reconsider: (line) => line.reconsider(),
      claim: (line, pid) => line.forTask("store").claim({ pid, demand }),
      groups: (line) => line.forTask("store").groups(),
      places: (line) => line.takePlaces([{ id: "moved", taskId: "store", demand, waitedMs: 0 }]),
    };
    // These answer about runs, so they refuse. A pass and reconsider return nothing, and
    // takePlaces returns the places it took, which it may on a line that runs nothing.
    const refused = new Set(["claim", "groups"]);
    let orders: string[][] = [[]];
    for (let length = 1; length <= 3; length++)
      orders = orders.flatMap((order) => Object.keys(calls).map((call) => [...order, call]));
    // A cut-off write, another shape and an empty file.
    for (const [text, why] of [
      ['[{"id":"not a hold"', "invalid JSON"],
      ['{"holds":[]}', "unexpected format"],
      ["", "invalid JSON"],
    ] as const) {
      const stateFile = join(scratchDir("store-unreadable-"), "holds.json");
      writeFileSync(stateFile, text);
      const refusal = `The computer's saved load holds could not be read at start (${why}); nothing started.`;
      for (const order of orders) {
        const line = new LoadLine({ stateFile, processes: async () => identities });
        for (const call of order) {
          const answer = async () => calls[call]?.(line, rowAt(identities, 0).pid);
          if (refused.has(call)) await expect(answer(), order.join(" ")).rejects.toThrow(refusal);
          else await answer();
          expect(readFileSync(stateFile, "utf8"), order.join(" ")).toBe(text);
          expect(existsSync(`${stateFile}.new`)).toBe(false);
        }
        line.dispose();
      }
    }
  }, 60_000);
});
