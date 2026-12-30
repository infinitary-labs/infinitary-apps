import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { resetCrewGroups } from "../crewGroups";
import { sweepLeftovers } from "./leftoverPrograms";
import {
  handOverStops,
  readStops,
  stopsFile,
  takeGroups,
  takeKeeps,
  takeStops,
  taskStopsCommand,
} from "./taskStops";

/**
 * Issue #3422's approved plan: a task carried on leaves its Linux group to
 * the successor's close, which sweeps it with its own
 * (docs/leftover-programs.md, "A task carried on by another").
 */

const STOP = { label: "test server", command: "kill 4242" };
const KEEP = { label: "nightly backup", check: "true", remove: "true" };
const command = (folder: string) => taskStopsCommand(folder, () => 0);

function folders() {
  const tasks = join(scratchDir("infinitary-stops-groups-"), "crewmates");
  return { a: join(tasks, "a1"), b: join(tasks, "b2"), c: join(tasks, "c3") };
}

describe("the groups a carried-on task leaves to its successor", () => {
  it("go on through every successor in turn, each once, and are taken once", () => {
    const { a, b, c } = folders();
    command(a).add(STOP);
    command(b).keep(KEEP);
    expect(handOverStops(a, b, "a1")).toEqual({ stops: 1, keeps: 0 });
    expect(handOverStops(b, c, "b2")).toEqual({ stops: 1, keeps: 1 });
    expect(readStops(c).groups).toEqual(["a1", "b2"]);
    expect(takeGroups(c)).toEqual(["a1", "b2"]);
    expect(takeGroups(c)).toEqual([]);
    expect(readStops(c).stops.map((stop) => stop.label)).toEqual([STOP.label]);
  });

  it("stay with the closing task when it hands on no stop or keep", () => {
    const { a, b, c } = folders();
    command(a).add(STOP);
    handOverStops(a, b, "a1");
    takeStops(b, { inside: false });
    expect(handOverStops(b, c, "b2")).toEqual({ stops: 0, keeps: 0 });
    expect(existsSync(stopsFile(c))).toBe(false);
    expect(takeGroups(b)).toEqual(["a1"]);
  });

  it("outlive every other change to the file, which goes once they are taken", () => {
    const { a, b } = folders();
    command(a).add(STOP);
    handOverStops(a, b, "a1");
    command(b).keep(KEEP);
    command(b).add({ ...STOP, label: "second server" });
    command(b).drop("s1");
    takeStops(b, { inside: false });
    takeKeeps(b);
    expect(readStops(b)).toMatchObject({ stops: [], groups: ["a1"] });
    expect(takeGroups(b)).toEqual(["a1"]);
    expect(existsSync(stopsFile(b))).toBe(false);
  });

  // The review of issue #3422's fix: a file left with these ids alone moves on with a first mate as if stops were left.
  it("leave no file behind at a close where the groups are off", async () => {
    resetCrewGroups();
    const { a, b } = folders();
    command(a).add({ ...STOP, command: "true" });
    handOverStops(a, b, "a1");
    expect(readStops(b).groups).toEqual(["a1"]);
    const report = await sweepLeftovers({
      taskId: "b2",
      taskFolder: b,
      folders: [],
      keeps: "keep",
    });
    expect(report.stops).toEqual([{ label: STOP.label, outcome: "ran" }]);
    expect(existsSync(stopsFile(b))).toBe(false);
  });
});
