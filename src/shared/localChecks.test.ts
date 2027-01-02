/**
 * What the merge card names of a project's local checks at the version it
 * offers (issue 1822, as its maintainer welcomed it: the results show with
 * the change's other evidence; docs/project-files.md, "Local checks").
 */
import { describe, expect, it } from "vitest";
import { type LocalCheckRun, localCheckReading } from "./localChecks";

const OLD = "a".repeat(40);
const OFFERED = "b".repeat(40);

function run(commit: string, outcomes: ("passed" | "failed")[], total = 2): LocalCheckRun {
  const commands = ["pnpm lint", "pnpm test"];
  return {
    commit,
    at: 1,
    total,
    steps: outcomes.map((outcome, index) => ({
      command: commands[index] ?? "pnpm audit",
      outcome,
      exitCode: outcome === "passed" ? 0 : 1,
      ms: 10,
    })),
  };
}

describe("a local check reading", () => {
  it("reads the newest run at the offered version, never one at an older version", () => {
    expect(localCheckReading([run(OLD, ["passed", "passed"])], OFFERED)).toEqual({
      kind: "not-run",
    });
    expect(
      localCheckReading(
        [run(OFFERED, ["passed", "failed"]), run(OFFERED, ["passed", "passed"])],
        OFFERED,
      ),
    ).toEqual({ kind: "passed", total: 2 });
  });

  it("names the step and command that failed", () => {
    expect(
      localCheckReading(
        [run(OFFERED, ["passed", "passed"]), run(OFFERED, ["passed", "failed"])],
        OFFERED,
      ),
    ).toEqual({ kind: "failed", step: 2, total: 2, command: "pnpm test" });
  });
});
