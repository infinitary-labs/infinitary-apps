import { computerResourceReadingSchema, type TaskWork } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { workFromReading } from "./taskWork";

// INA-7 part 2, "quiet-turn-facts": the home reads a task's work facts from the
// reading of the computer the task runs on; a reading that is not fresh, or that
// an older computer sent without them, gives none.
const WORK: TaskWork = {
  programs: ["node"],
  windowMs: 600_000,
  cpuCores: 0.01,
  quietMs: 600_000,
};
const share = { cpuCores: 0.01, residentBytes: 80_000_000, processCount: 1 };

function fresh(tasks: { taskId: string; work?: TaskWork }[]) {
  return computerResourceReadingSchema.parse({
    status: "fresh",
    ageMs: 1_000,
    observation: {
      epoch: "5f0f6a58-8a5f-4d6e-9d3b-0f6a2f1c9a11",
      sequence: 3,
      status: "sampled",
      sampleMs: 3_250,
      cpu: { logicalCpus: 8, idleFraction: 0.9 },
      memory: { totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 },
      processes: {
        status: "sampled",
        processCount: 2,
        tasks: tasks.map((task) => ({ ...share, ...task })),
        other: share,
      },
    },
  });
}

describe("a task's work facts from its computer's reading", () => {
  it("returns the work row of the task asked for", () => {
    const reading = fresh([{ taskId: "a" }, { taskId: "b", work: WORK }]);
    expect(workFromReading(reading, "b")).toEqual(WORK);
    expect(workFromReading(reading, "a")).toBeUndefined();
  });

  it("returns nothing for a reading that is not fresh", () => {
    expect(
      workFromReading(
        computerResourceReadingSchema.parse({ status: "unknown", reason: "stale" }),
        "b",
      ),
    ).toBeUndefined();
  });
});
