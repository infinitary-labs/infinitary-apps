import { describe, expect, it } from "vitest";
import { inLanguage } from "./i18n/current";
import { macBookResourcesView } from "./macBookResourceReading";
import { panelComputerResources, panelComputerRuns } from "./panelResources";
import {
  type ComputerResourcesView,
  computerResourcesSchema,
  taskResourceWords,
  validMemoryUsedBytes,
} from "./resources";

describe("panelComputerResources", () => {
  it("gives a panel installed memory, the figure and pressure, and no raw counts", () => {
    const projected = panelComputerResources(macBookResourcesView);
    const fresh = projected.computers[0]?.reading;
    expect(fresh).toEqual({
      status: "fresh",
      ageMs: 40,
      memoryUsedBytes: 16_436_215_808,
      observation: {
        status: "sampled",
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: 10, idleFraction: 0.4 },
        memory: { totalBytes: 25_769_803_776, memoryPressure: "normal" },
      },
    });
    expect(projected.computers[1]?.reading).toEqual({ status: "unknown", reason: "stale" });
  });

  it("omits the figure when the reading has none, rather than reporting zero", () => {
    const first = macBookResourcesView.computers[0];
    if (first?.reading.status !== "fresh") throw new Error("fixture");
    const { memoryUsedBytes: _dropped, ...reading } = first.reading;
    const projected = panelComputerResources({
      computers: [{ ...first, reading }],
    });
    const fresh = projected.computers[0]?.reading;
    expect(fresh?.status).toBe("fresh");
    expect(fresh && "memoryUsedBytes" in fresh).toBe(false);
  });
});

// Intent: issue #1549: `computers.runs` gives a panel each
// computer's heavy-run line, never a command, argument, path or program name, and
// `computers.resources` stays without runs.
describe("panelComputerRuns", () => {
  // The program names are what a computer's crew, capture and macOS readings carry beside the runs.
  const waiting = {
    id: "3c2f1a90-6b4d-4e87-a1d5-92f0c7b8e614",
    taskId: "a41f9c02",
    demand: { cpu: 2, memoryBytes: 3_145_728_000 },
    state: "waiting",
    ahead: 0,
    reason: "capacity",
    free: { cpu: 0.89, memoryBytes: 0 },
    diskFreeBytes: 4_294_967_296,
    ageMs: 140_291,
  } as const;
  const running = {
    id: "7d0a4c51-3b8e-4f2a-9c46-1e5b8a2d6f30",
    taskId: "5d80b3e7",
    demand: { cpu: 1, memoryBytes: 2_147_483_648 },
    state: "running",
    ahead: 0,
    ageMs: 512_004,
    runningMs: 498_120,
    container: true,
  } as const;
  const [first, second] = macBookResourcesView.computers;
  if (!first || !second) throw new Error("fixture");
  const view: ComputerResourcesView = computerResourcesSchema.parse({
    computers: [
      {
        ...first,
        load: {
          status: "fresh",
          runs: [
            {
              ...running,
              priority: 1,
              rebuild: true,
              quietMs: 60_000,
              processesLeft: 2,
              overAsk: { processors: { times: 2, used: 1.8, overMs: 312_000 } },
              fillsGraphics: { busyFraction: 0.97, runPart: 0.91, overMs: 64_000 },
            },
            waiting,
          ],
          crew: {
            ceilingBytes: 8_589_934_592,
            events: [
              {
                id: "e1",
                taskId: "a41f9c02",
                kind: "stopped",
                program: "node /Users/a/repo/vitest.mjs",
                memoryBytes: 9_000_000_000,
                ceilingBytes: 8_589_934_592,
                agoMs: 1_000,
              },
            ],
          },
          captureStops: [{ id: "c1", device: "camera", program: "ffmpeg", agoMs: 2_000 }],
          privacyWaits: [
            {
              id: "w1",
              taskId: "a41f9c02",
              question: "any",
              program: "osascript",
              state: "waiting",
              agoMs: 3_000,
            },
          ],
        },
      },
      // A line last read with a run in it, since out of reach.
      { ...second, load: { status: "unknown", runs: [waiting], scheduler: "off" } },
      {
        computerId: "c2",
        label: "studio",
        reading: { status: "unknown", reason: "out-of-reach" },
        load: {
          status: "unknown",
          runs: [],
          stopped: { cause: "disk-full", since: 1_798_700_000_000 },
        },
      },
      { computerId: "c3", label: "laptop", reading: { status: "unknown", reason: "missing" } },
      // A line that cannot save its runs still answers, and says so.
      {
        computerId: "c4",
        label: "rack",
        reading: { status: "unknown", reason: "missing" },
        load: {
          status: "fresh",
          runs: [waiting],
          stopped: { cause: "not-writable", since: 1_798_700_000_000 },
        },
      },
    ],
  });

  it("gives each line's runs by the named fields alone, the last known ones for a line it cannot read", () => {
    expect(panelComputerRuns(view)).toStrictEqual({
      computers: [
        {
          computerId: first.computerId,
          label: first.label,
          line: { status: "fresh", runs: [running, waiting] },
        },
        {
          computerId: second.computerId,
          label: second.label,
          line: { status: "unknown", scheduler: "off", runs: [waiting] },
        },
        {
          computerId: "c2",
          label: "studio",
          line: {
            status: "unknown",
            stopped: { cause: "disk-full", since: 1_798_700_000_000 },
            runs: [],
          },
        },
        { computerId: "c3", label: "laptop", line: { status: "unknown" } },
        {
          computerId: "c4",
          label: "rack",
          line: {
            status: "fresh",
            stopped: { cause: "not-writable", since: 1_798_700_000_000 },
            runs: [waiting],
          },
        },
      ],
    });
  });

  it("leaves `computers.resources` with no runs", () => {
    for (const computer of panelComputerResources(view).computers)
      expect(Object.keys(computer)).toStrictEqual(["computerId", "label", "reading"]);
  });
});

describe("validMemoryUsedBytes", () => {
  it("accepts a figure up to installed memory and refuses one past it", () => {
    expect(validMemoryUsedBytes(100, undefined)).toBe(true);
    expect(validMemoryUsedBytes(100, 100)).toBe(true);
    expect(validMemoryUsedBytes(100, 101)).toBe(false);
  });
});

// INF-1621: the real new Use row exposed "1 processes"; numeric readouts keep singular units singular.
describe("task resource words", () => {
  it("renders one process and processor distinctly from plural counts", () => {
    const residentBytes = 48_807_936;
    expect(taskResourceWords({ cpuCores: 1, residentBytes, processCount: 1 })).toMatch(
      /^1\.00 processor\s.*\s1 process$/,
    );
    expect(taskResourceWords({ cpuCores: 0, residentBytes, processCount: 2 })).toMatch(
      /^0\.00 processors\s.*\s2 processes$/,
    );
  });

  // Intent (INF-17525): "the values under a task record's Load and Cost labels
  // read in the window's language from the catalog". The large share
  // is the Mac mini reading src/core/placed/resourcePressure.test.ts holds.
  it("words a share in the window's language, with its own decimals and plural forms", () => {
    const large = { cpuCores: 1.62, residentBytes: 41_613_053_133, processCount: 977 };
    const small = { residentBytes: 46_137_344, processCount: 1 };
    const words = (tag: string) =>
      inLanguage(tag, () => [taskResourceWords(large), taskResourceWords(small)]);
    expect(words("en")).toEqual([
      "1.62 processors\u200338.76 GB resident\u2003977 processes",
      "Processor use unavailable\u200344.0 MB resident\u20031 process",
    ]);
    expect(words("de")).toEqual([
      "1,62 Prozessoren\u200338,76 GB im Speicher\u2003977 Prozesse",
      "Prozessorauslastung nicht verfügbar\u200344,0 MB im Speicher\u20031 Prozess",
    ]);
    expect(words("ru")).toEqual([
      "1,62 процессора\u200338,76\u00a0ГБ в памяти\u2003977 процессов",
      "Нагрузка на процессор недоступна\u200344,0\u00a0МБ в памяти\u20031 процесс",
    ]);
  });
});
