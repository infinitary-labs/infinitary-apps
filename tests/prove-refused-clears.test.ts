import { describe, expect, it, vi } from "vitest";
import { type MainDeps, main } from "../scripts/prove-refused-clears.ts";
import type { ProofReport } from "../scripts/refused-clears.ts";

/** The command's own words and exit codes, with the proof itself stood in for. */
function deps(report: ProofReport): { deps: MainDeps; printed: string[]; closed: () => boolean } {
  const printed: string[] = [];
  let closed = false;
  return {
    printed,
    closed: () => closed,
    deps: {
      print: (line) => printed.push(line),
      load: async () => ({
        module: {
          proveRefusedClears: async () => report,
          describeProof: (made: ProofReport) =>
            made.steps.map((step) => `${step.ok ? "PASS" : "FAIL"} ${step.say}`).join("\n"),
        },
        close: async () => {
          closed = true;
        },
      }),
    },
  };
}

describe("prove-refused-clears", () => {
  it("exits 0 and prints each step when every step held", async () => {
    const run = deps({ ok: true, steps: [{ ok: true, say: "A1. said" }] });
    expect(await main([], run.deps)).toBe(0);
    expect(run.printed).toEqual(["PASS A1. said"]);
    expect(run.closed()).toBe(true);
  });

  it("exits 1 when a step did not hold", async () => {
    const run = deps({
      ok: false,
      steps: [
        { ok: true, say: "A1" },
        { ok: false, say: "A3" },
      ],
    });
    expect(await main([], run.deps)).toBe(1);
    expect(run.printed[0]).toContain("FAIL A3");
    expect(run.closed()).toBe(true);
  });

  it("prints its usage for --help and refuses an unknown argument without running anything", async () => {
    const run = deps({ ok: true, steps: [] });
    const load = vi.fn(run.deps.load);
    expect(await main(["--help"], { ...run.deps, load })).toBe(0);
    expect(run.printed.join("\n")).toContain("prove-refused-clears");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["--bogus"], { ...run.deps, load })).toBe(2);
    error.mockRestore();
    expect(load).not.toHaveBeenCalled();
  });
});
