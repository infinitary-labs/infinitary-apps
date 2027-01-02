import { describe, expect, test } from "vitest";
import type { CrewProgram } from "../crewGroups";
import { CREW, events, pressure, watchCrewFiles as watch } from "./crewMemoryTestKit";

describe("the crew's memory watch, for the slowing wake's limit (#2950)", () => {
  // #2950: a slowed task below the wake limit wakes nobody, so a stretch that starts
  // there must be reported again when the task grows to it. The limit is 1 GiB on that
  // issue's computer, and a quarter of the ceiling on one with 2 GiB of memory, whose whole
  // ceiling is 0.5 GiB (asked in the review of #3261).
  test.each([
    {
      limit: "1 GiB",
      ceilingBytes: 24_910_000_000,
      small: 600_059_904,
      below: 1_073_741_823,
      reached: 1_073_741_824,
      above: 1_279_081_267,
    },
    {
      limit: "a quarter of a 0.5 GiB ceiling",
      ceilingBytes: 536_870_912,
      small: 67_108_864,
      below: 134_217_727,
      reached: 134_217_728,
      above: 424_550_400,
    },
  ])(
    "reports a held stretch again under its own id, once, when the task grows to $limit within it",
    async ({ ceilingBytes, small, below, reached, above }) => {
      const hog: CrewProgram = {
        owner: "fxheld",
        program: "python3 hog.py 32",
        unit: "infinitary-task-fxheld-a1b2c3d4",
        started: 0,
      };
      const { memory, files, clock, kept } = watch([hog], { ceilingBytes });
      const task = `${CREW}/infinitary-crew-fxheld.slice`;
      const scope = `${task}/infinitary-task-fxheld-a1b2c3d4.scope`;
      let high = 0;
      let stalled = 0;
      const heldAt = async (bytes: number) => {
        clock.now += 5_000;
        high += 5_074;
        stalled += 7_902_793;
        files.set(`${CREW}/memory.events`, events(high));
        files.set(`${task}/memory.events`, events(0));
        files.set(`${task}/memory.pressure`, pressure("44.18", stalled));
        files.set(`${task}/memory.current`, `${bytes}\n`);
        files.set(`${scope}/memory.events`, events(0));
        files.set(`${scope}/memory.current`, `${bytes}\n`);
        await memory.look();
      };
      await heldAt(small);
      await heldAt(small);
      await heldAt(below);
      expect(kept).toMatchObject([{ kind: "held", memoryBytes: small }]);
      await heldAt(reached);
      // Down and up again in the same stretch is not news.
      await heldAt(small);
      await heldAt(above);
      expect(kept).toMatchObject([
        { id: "lab-1", kind: "held", memoryBytes: small },
        { id: "lab-1", kind: "held", memoryBytes: reached },
      ]);
      expect(memory.reading()?.events).toMatchObject([{ id: "lab-1", memoryBytes: reached }]);
    },
  );

  // #2950: a home that fell behind must still read a stop, however
  // many tasks were slowed after it.
  test("carries a stop past the reading's 200 events, and leaves out the oldest slowing", async () => {
    const owners = Array.from({ length: 201 }, (_, index) => `fx${index}`);
    const programs = owners.map<CrewProgram>((owner) => ({
      owner,
      program: "pnpm test",
      unit: `infinitary-task-${owner}-a1b2c3d4`,
      started: 0,
    }));
    const { memory, files, clock } = watch(programs);
    const look = async ({ high = 0, stalled = 0, stops = 0 }) => {
      files.set(`${CREW}/memory.events`, events(high));
      for (const owner of owners) {
        const task = `${CREW}/infinitary-crew-${owner}.slice`;
        files.set(`${task}/memory.events`, events(0, { kills: owner === "fx0" ? stops : 0 }));
        files.set(`${task}/memory.pressure`, pressure("44.18", owner === "fx0" ? 0 : stalled));
        files.set(`${task}/memory.current`, "126418944\n");
      }
      clock.now += 5_000;
      await memory.look();
    };
    await look({});
    await look({ stops: 1 });
    await look({ high: 5_074, stalled: 7_902_793, stops: 1 });
    const read = memory.reading()?.events ?? [];
    expect(read).toHaveLength(200);
    expect(read.filter(({ kind }) => kind === "stopped").map(({ taskId }) => taskId)).toEqual([
      "fx0",
    ]);
    expect(read.map(({ taskId }) => taskId)).not.toContain("fx1");
    expect(read.at(-1)?.taskId).toBe("fx200");
  });
});
