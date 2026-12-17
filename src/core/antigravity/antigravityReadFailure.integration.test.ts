import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgyCommandScenario } from "../../../tests/helpers/agyCommandStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { failureReasonOf, readUsageReport, type UsageRead } from "./antigravityUsage";

/**
 * Intent: issue 855 - an allowance read that gives nothing says why, and it
 * says the program is signed out only on the program's own word.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/agyCommandStandIn.ts");

/** agy 1.5.26's own answer to `agy usage --json` with no usable sign-in. */
const SIGNED_OUT_ANSWER =
  "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n";

/**
 * One read of the stand-in program playing `scenario`, with a scratch folder
 * as the person's home; `started` says whether its sign-in check has begun.
 */
function reading(scenario: AgyCommandScenario) {
  const dir = scratchDir("infinitary-agy-read-failure-");
  const scenarioPath = join(dir, "scenario.json");
  const logPath = join(dir, "agy-log.jsonl");
  const person = join(dir, "person");
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, "");
  mkdirSync(person);
  const read = readUsageReport({
    launch: () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] }),
    env: { ...process.env, HOME: person },
    readHome: join(dir, "usage-home"),
  });
  const started = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .some((line) => (JSON.parse(line) as { args?: string[] }).args?.[0] === "usage");
  return { read, started };
}

function reasonOf(read: UsageRead): string | undefined {
  return read.status === "ok" ? undefined : failureReasonOf(read);
}

describe("why an Antigravity allowance read gave nothing", () => {
  it("is a sign-out when the program's own sign-in check says so", async () => {
    const read = await reading({ usage: { stderr: SIGNED_OUT_ANSWER, exit: 1 } }).read;

    expect(reasonOf(read)).toBe("agy_signed_out");
  });

  it("is no sign-out when the sign-in check exits the same way without saying so", async () => {
    const read = await reading({ usage: { exit: 1 } }).read;

    expect(reasonOf(read)).toBe("agy_failed");
  });

  it("is no sign-out when the usage report itself exits the way the sign-in check does", async () => {
    const read = await reading({ print: { exit: 1 } }).read;

    expect(reasonOf(read)).toBe("agy_failed");
  });

  it("is no sign-out when the sign-in check is stopped at its time limit", async () => {
    // The limit's wait is held still until the stand-in has started and can
    // hear the stop, as the report's is in antigravityAccount.integration.test.ts.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const run = reading({ usage: { hang: true } });
      while (!run.started()) await new Promise((resolve) => setImmediate(resolve));
      vi.advanceTimersToNextTimer();
      const read = await run.read;

      expect(reasonOf(read)).toBe("agy_failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a missing program when no program is installed", async () => {
    const read = await readUsageReport({
      launch: () => undefined,
      readHome: join(scratchDir("infinitary-agy-read-failure-"), "usage-home"),
    });

    expect(reasonOf(read)).toBe("agy_missing");
  });
});
