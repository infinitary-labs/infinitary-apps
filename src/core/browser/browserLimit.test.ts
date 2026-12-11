import { totalmem } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LINUX_4GB_2,
  LINUX_8GB_2,
  LINUX_16GB_4,
  MAC_8GB,
  MAC_16GB,
  MAC_32GB_12,
  MAC_MINI_64GB_14,
  MAC_STUDIO_128GB_20,
} from "../../../tests/helpers/computerSizes";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import { taskBrowserLimit, thisComputerSize } from "./browserLimit";

/**
 * How many task browsers a computer runs at once, from its own memory and
 * processors (#528's plan: one per 4 GB of installed memory rounded to the
 * nearest GB, at most one per logical processor, from 1 to 16; a Linux
 * container's memory cap counts).
 */

const GIB = 1024 ** 3;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a computer's task browser limit", () => {
  it.each([
    ["a 4 GB Linux server", LINUX_4GB_2, 1],
    ["an 8 GB Mac", MAC_8GB, 2],
    ["a two-processor 7.9 GB Linux runner", LINUX_8GB_2, 2],
    ["a 16 GB Mac, as before", MAC_16GB, 4],
    ["a 16 GB Linux machine reading 15.6 GiB", LINUX_16GB_4, 4],
    ["a 32 GB Mac with 12 processors", MAC_32GB_12, 8],
    ["a 64 GB Mac mini with 14 processors", MAC_MINI_64GB_14, 14],
    ["a 128 GB Mac Studio", MAC_STUDIO_128GB_20, 16],
  ])("is worked out for %s", (_, size, limit) => {
    expect(taskBrowserLimit(size)).toBe(limit);
  });

  it("is at most one per processor", () => {
    expect(taskBrowserLimit({ memoryBytes: 64 * GIB, processors: 2 })).toBe(2);
  });

  it("counts a Linux container's memory cap below the installed memory", () => {
    vi.spyOn(process, "constrainedMemory").mockReturnValue(8 * GIB);
    expect(thisComputerSize().memoryBytes).toBe(Math.min(8 * GIB, totalmem()));
  });

  it("reads the installed memory with no cap, or an unlimited one", () => {
    vi.spyOn(process, "constrainedMemory").mockReturnValue(0);
    expect(thisComputerSize().memoryBytes).toBe(totalmem());
    vi.spyOn(process, "constrainedMemory").mockReturnValue(2 ** 63);
    expect(thisComputerSize().memoryBytes).toBe(totalmem());
  });

  // Formal verification, bounded check: every memory reading from 0 to
  // 256 GiB in 1/8 GiB steps, a byte either side of each whole GiB, and
  // 0 to 64 processors, run on the real rule.
  it("stays from 1 to 16 and at most the processors on every computer up to 256 GB and 64 processors", () => {
    const bad: string[] = [];
    for (let eighths = 0; eighths <= 256 * 8; eighths += 1) {
      const base = (eighths * GIB) / 8;
      const readings = eighths % 8 === 0 ? [base - 1, base, base + 1] : [base];
      for (const memoryBytes of readings) {
        for (let processors = 0; processors <= 64; processors += 1) {
          const limit = taskBrowserLimit({ memoryBytes, processors });
          const ok =
            Number.isInteger(limit) &&
            limit >= 1 &&
            limit <= 16 &&
            (processors < 1 || limit <= processors);
          if (!ok) bad.push(`${memoryBytes} bytes, ${processors} processors: ${limit}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("is 1 for a reading it cannot use", () => {
    for (const memoryBytes of [Number.NaN, -GIB, 0]) {
      expect(taskBrowserLimit({ memoryBytes, processors: 8 })).toBe(1);
    }
    expect(taskBrowserLimit({ memoryBytes: 16 * GIB, processors: Number.NaN })).toBe(1);
  });
});

const PAGE = { url: "http://localhost:5173/" };

describe("an open past a computer's own limit", () => {
  it("is refused on a 64 GB, 14-processor Mac at the fifteenth, in words", async () => {
    const { browsers, pages } = harness({ max: taskBrowserLimit(MAC_MINI_64GB_14) });
    for (let task = 1; task <= 14; task += 1) {
      expect((await browsers.forTask(`t${task}`).navigate(PAGE)).text).toContain("Opened");
    }
    const fifteenth = await browsers.forTask("t15").navigate(PAGE);
    expect(fifteenth.text).toBe(
      "Fourteen task browsers are already open on this computer, the most it runs at once. This task's opens once one of them closes: try again later, or carry on without it.",
    );
    expect(pages.filter((page) => !page.closed)).toHaveLength(14);
  });

  it("is refused on a 4 GB computer at the second", async () => {
    const { browsers } = harness({ max: taskBrowserLimit(LINUX_4GB_2) });
    await browsers.forTask("t1").navigate(PAGE);
    expect((await browsers.forTask("t2").navigate(PAGE)).text).toContain(
      "One task browsers are already open on this computer",
    );
  });
});

type Step = { kind: "open" | "close"; task: number } | { kind: "settle" };

function* sequences(alphabet: Step[], length: number): Generator<Step[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of sequences(alphabet, length - 1)) {
    for (const step of alphabet) yield [...rest, step];
  }
}

// Formal verification, bounded check: a computer never runs more task
// browsers than its limit. For limits 1 to 3, with one task more than the
// limit, every order of up to five steps - an open, a close, each left
// running while the next starts, or waiting for all of them - on the real
// TaskBrowsers.
describe("a computer's open task browsers", () => {
  it("never pass its limit, in every order of opens and closes", async () => {
    const bad: string[] = [];
    for (const [limit, length] of [
      [1, 5],
      [2, 5],
      [3, 4],
    ] as const) {
      const tasks = limit + 1;
      const alphabet: Step[] = [{ kind: "settle" }];
      for (let task = 1; task <= tasks; task += 1) {
        alphabet.push({ kind: "open", task }, { kind: "close", task });
      }
      for (const steps of sequences(alphabet, length)) {
        let pages: FakePage[] = [];
        const live = () => pages.filter((page) => !page.closed).length;
        const h = harness({
          max: limit,
          // The host is asked for a browser: count what already runs then.
          refuseOpen: () => {
            if (live() >= limit) bad.push(`${limit}: ${JSON.stringify(steps)} opened past it`);
            return false;
          },
        });
        pages = h.pages;
        let running: Promise<unknown>[] = [];
        for (const step of [...steps, { kind: "settle" } as const]) {
          if (step.kind === "settle") {
            await Promise.all(running);
            running = [];
          } else {
            const browser = h.browsers.forTask(`t${step.task}`);
            running.push(step.kind === "open" ? browser.navigate(PAGE) : browser.close());
          }
          if (live() > limit) bad.push(`${limit}: ${JSON.stringify(steps)} ran ${live()}`);
        }
        h.browsers.closeAll();
      }
    }
    expect(bad).toEqual([]);
  }, 120_000);
});
