import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { AgyCommandScenario } from "../../../tests/helpers/agyCommandStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { failureReasonOf, readUsageReport, type UsageRead } from "./antigravityUsage";

/**
 * Intent: issue 855 - an allowance read that gives nothing says why, and it
 * says the program is signed out only on the program's own word.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/agyCommandStandIn.ts");

/** One line of the stand-in's log: one start of the program. */
const StandInStart = z.object({ args: z.array(z.string()).optional() });

/** agy 1.5.26's own answer to `agy usage --json` with no usable sign-in. */
const SIGNED_OUT_ANSWER =
  "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n";

/**
 * The stand-in program playing `scenario`; `commands` lists the first word of
 * each start, in order.
 */
function standIn(scenario: AgyCommandScenario) {
  const dir = scratchDir("infinitary-agy-read-failure-");
  const scenarioPath = join(dir, "scenario.json");
  const logPath = join(dir, "agy-log.jsonl");
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, "");
  const launch = () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] });
  const commands = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => StandInStart.parse(JSON.parse(line)).args?.[0]);
  return { launch, commands };
}

/**
 * One read of the stand-in program playing `scenario`, with a scratch folder
 * as the person's home; `started` says whether its sign-in check has begun.
 */
function reading(scenario: AgyCommandScenario) {
  const agy = standIn(scenario);
  const dir = scratchDir("infinitary-agy-read-failure-");
  const person = join(dir, "person");
  mkdirSync(person);
  const read = readUsageReport({
    launch: agy.launch,
    env: { ...process.env, HOME: person },
    readHome: join(dir, "usage-home"),
  });
  const started = () => agy.commands().includes("usage");
  return { read, started };
}

function reasonOf(read: UsageRead): string | undefined {
  return read.status === "ok" ? undefined : failureReasonOf(read);
}

describe("why an Antigravity allowance read gave nothing", () => {
  test("is a sign-out when the program's own sign-in check says so", async () => {
    const read = await reading({ usage: { stderr: SIGNED_OUT_ANSWER, exit: 1 } }).read;

    expect(reasonOf(read)).toBe("agy_signed_out");
  });

  test("is no sign-out when the sign-in check exits the same way without saying so", async () => {
    const read = await reading({ usage: { exit: 1 } }).read;

    expect(reasonOf(read)).toBe("agy_failed");
  });

  test("is no sign-out when the usage report itself exits the way the sign-in check does", async () => {
    const read = await reading({ print: { exit: 1 } }).read;

    expect(reasonOf(read)).toBe("agy_failed");
  });

  test("is no sign-out when the sign-in check is stopped at its time limit", async () => {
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

  test("is a missing program when no program is installed", async () => {
    const read = await readUsageReport({
      launch: () => undefined,
      readHome: join(scratchDir("infinitary-agy-read-failure-"), "usage-home"),
    });

    expect(reasonOf(read)).toBe("agy_missing");
  });

  // #1965 (Linux, agy 1.6.0) and #855 (a Mac, agy 1.5.30), reproduced by
  // INF-15180: agy finds a unified sign-in in the system keyring only through the empty
  // `.gemini/antigravity-unified-session` it writes in its home, so a read in
  // a home of the app's own answered "Please sign in" and kept no reading
  // while the program itself was signed in.
  test("reads a unified sign-in on every system, and finds none once agy's home has no marker", async () => {
    const report = readFileSync("tests/fixtures/antigravity/usage-report.json", "utf8");
    const signedOut = readFileSync("tests/fixtures/antigravity/usage-signed-out.txt", "utf8");
    expect(signedOut).toBe(
      "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n",
    );
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const agy = standIn({ print: { stdout: report, exit: 0 }, unifiedSignIn: { platform } });
      const person = scratchDir("infinitary-agy-person-");
      const marker = join(person, ".gemini", "antigravity-unified-session");
      mkdirSync(join(person, ".gemini"));
      writeFileSync(marker, "");
      const env =
        platform === "win32"
          ? { ...process.env, HOME: scratchDir("infinitary-agy-other-"), USERPROFILE: person }
          : { ...process.env, HOME: person, USERPROFILE: undefined };
      const readHome = join(scratchDir("infinitary-agy-account-"), "usage-home");

      const signedIn = await readUsageReport({ launch: agy.launch, env, readHome, platform });

      expect(signedIn, platform).toMatchObject({
        status: "ok",
        windows: [{ windowId: "model:gemini:7d" }, { windowId: "model:claude+gpt:7d" }],
      });
      // The read home's marker goes with it; the person's stays as it was.
      expect(existsSync(readHome), platform).toBe(false);
      expect(readFileSync(marker, "utf8"), platform).toBe("");

      // agy signed out: it removes its marker, and the read stays signed out too.
      rmSync(marker);
      const after = await readUsageReport({ launch: agy.launch, env, readHome, platform });

      expect(after, platform).toEqual({
        status: "unreadable",
        detail: "sign-in check exit 1",
        signedOut: true,
      });
      expect(agy.commands(), platform).toEqual(["usage", "-p", "usage"]);
    }
  });
});
