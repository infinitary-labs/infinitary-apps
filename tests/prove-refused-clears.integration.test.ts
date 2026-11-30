import { describe, expect, it, vi } from "vitest";
import { describeProof, proveRefusedClears } from "../scripts/refused-clears.ts";

/**
 * `pnpm prove:refused-clears` (docs/quota.md, "A refusal and the sign-in it
 * was about"): the command's own flow, run for real against the boxed Claude
 * client and a stub of the Anthropic API, so the command that proves a refused
 * login clears is itself proven to pass. No credential is read, nothing is
 * billed.
 */
vi.setConfig({ testTimeout: 60_000 });

describe("the refused-login proof", () => {
  it("holds every step: a refusal is held, clears on sign-in, and requests flow", async () => {
    const report = await proveRefusedClears();
    expect(report.steps.filter((step) => !step.ok)).toEqual([]);
    expect(report.steps.map((step) => step.say.slice(0, 2))).toEqual([
      "A1",
      "A2",
      "A3",
      "A4",
      "A5",
      "B1",
      "B2",
    ]);
    expect(report.ok).toBe(true);
    expect(describeProof(report)).toContain("Proved: a refusal clears on sign-in");
  });
});
