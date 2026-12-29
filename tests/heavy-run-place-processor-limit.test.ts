import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { oneRunMostProcessors } from "../scripts/heavy-run-place";
import type { ResourceObservation } from "../src/shared/resources";
import { computerLines, repoRoot, start } from "./helpers/heavyRunLine";

// Issue #2993 and its upstream review: built-in checks must not ask more than the line permits.
vi.setConfig({ testTimeout: 40_000 });

it.each([
  [2, 1.6],
  [4, 3.2],
  [8, 6.4],
  [12, 9.600000000000001],
  [14, 11.200000000000001],
])("gives a %i-processor computer a one-run ceiling of %s", (processors, expected) => {
  expect(oneRunMostProcessors(processors)).toBe(expected);
});

const computerLine = computerLines();
const module = pathToFileURL(join(repoRoot, "scripts", "heavy-run-place.ts")).href;

it.each(["oversized", "fitting"] as const)(
  "starts the %s built-in claim on an isolated line",
  async (size) => {
    const { line, shell } = await computerLine();
    const requested = size === "oversized" ? 20 : 4;
    const expected = size === "oversized" ? 8 : 4;
    // Match SCR-380's recorded computer; the child uses its ten-processor count too.
    const reading: ResourceObservation = {
      epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
      sequence: 1,
      status: "sampled",
      sampleMs: 250,
      cpu: { logicalCpus: 10, idleFraction: 0.77 },
      memory: {
        totalBytes: 25_165_824 * 1024,
        freeBytes: 356_672 * 1024,
        purgeableBytes: 335_184 * 1024,
        fileBackedBytes: 6_852_624 * 1024,
      },
    };
    line.observe(reading, null);
    const run = start(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import os from "node:os";
    import { syncBuiltinESMExports } from "node:module";
    os.availableParallelism = () => 10;
    syncBuiltinESMExports();
    const { takeHeavyRunPlace } = await import(${JSON.stringify(module)});
    const place = await takeHeavyRunPlace("check-changed", {
      needs: { processors: ${requested}, memoryMib: 512 },
      log: (line) => console.log(line),
    });
    console.log("payload started", JSON.stringify(place.needs));
    place.close();
  `,
      ],
      shell("bounded-check"),
    );
    try {
      expect(await run.exited).toBe(0);
      expect(run.output()).toContain(`payload started {"processors":${expected},"memoryMib":512}`);
      console.info("Bounded built-in check:", run.output());
    } finally {
      if (run.child.exitCode === null) run.child.kill();
    }
  },
);
