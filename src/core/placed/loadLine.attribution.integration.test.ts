import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import { processesFromPs } from "./processResources";

it("retains reservations when a fresh reading cannot confirm an earlier exit", async () => {
  // The recorded process identities include a helper that outlives its leader.
  const initial = processesFromPs(`  4301  4210  4210 0:00.02  2800 Tue Nov  3 16:25:01 2026
  4302  4301  4302 0:00.04  3120 Tue Nov  3 16:25:01 2026
  4402  4210  4210 0:00.02  2800 Tue Nov  3 21:25:10 2026
  4403  4402  4403 0:00.03  3100 Tue Nov  3 21:25:10 2026`);
  const helper = processesFromPs("19260 1 4302 0:00.04 7980 Tue Nov  3 16:31:44 2026");
  if (!initial || !helper) throw new Error("Recorded process metadata is unavailable");
  let rows = initial;
  const line = new LoadLine({
    stateFile: join(scratchDir("attribution-line-"), "holds.json"),
    processes: async () => rows,
    groupExists: () => true,
  });
  const sample: ResourceObservation = {
    epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
    sequence: 1,
    status: "sampled",
    sampleMs: 2000,
    cpu: { logicalCpus: 2, idleFraction: 0 },
    memory: {
      totalBytes: 8 * 1024 ** 3,
      freeBytes: 0,
      availableBytes: 0,
      memoryPressure: "normal",
    },
  };
  const observePaired = (observation: ResourceObservation) => {
    const started = performance.now() - 10;
    line.observe(observation, rows, started, undefined, undefined, {
      began: started,
      ended: started + 1,
      memoryStarted: started + 2,
      memoryEnded: started + 3,
    });
  };
  try {
    observePaired(sample);
    expect(
      (await line.forTask("first").claim({ pid: 4302, demand: { cpu: 2, memoryBytes: 1024 ** 3 } }))
        .state,
    ).toBe("running");
    expect(
      (
        await line
          .forTask("second")
          .claim({ pid: 4403, demand: { cpu: 2, memoryBytes: 1024 ** 3 } })
      ).state,
    ).toBe("waiting");
    rows = [...initial.filter((row) => row.pid !== 4302), ...helper];
    observePaired({ ...sample, memory: { ...sample.memory, memoryPressure: "warning" } });
    expect(line.snapshot().runs.find((run) => run.taskId === "second")?.state).toBe("waiting");
    line.observe(sample, null);
    expect(line.snapshot().runs.find((run) => run.taskId === "second")?.state).toBe("waiting");
    const started = performance.now();
    line.observe(sample, rows, started, undefined, undefined, {
      began: started - 100,
      ended: started - 50,
      memoryStarted: started - 20,
      memoryEnded: started - 10,
    });
    expect(line.snapshot().runs.find((run) => run.taskId === "second")?.state).toBe("waiting");
    line.observe(sample, rows);
    expect(line.snapshot().runs.find((run) => run.taskId === "second")?.state).toBe("waiting");
    observePaired(sample);
    expect(line.snapshot().runs.find((run) => run.taskId === "second")?.state).toBe("running");
    expect(line.snapshot().runs.find((run) => run.taskId === "first")?.state).toBe("running");
  } finally {
    line.dispose();
  }
});
