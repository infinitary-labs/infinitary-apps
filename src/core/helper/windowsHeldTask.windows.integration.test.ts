import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { windowsWatcherScript } from "./updateTrial";
import { heldTaskFile, heldTaskScript, windowsHeldStarts } from "./windowsHeldTask";

/**
 * The scripts for a start Windows holds back (#2404;
 * docs/helper/a-start-windows-holds-back.md) under Windows' own PowerShell and
 * Task Scheduler, run by windows.yml's tests job. No test registers a task, so
 * the label here is one Task Scheduler does not hold.
 */

const SYSTEM32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const POWERSHELL = join(SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe");
const REG = join(SYSTEM32, "reg.exe");
const SIGN_IN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

function runScript(script: string) {
  const file = join(scratchDir("held-task-"), "script.ps1");
  writeFileSync(file, script);
  return spawnSync(
    POWERSHELL,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
    { encoding: "utf8" },
  );
}

describe.runIf(process.platform === "win32")("a start Windows holds back, under Windows", () => {
  const label = `com.getinfinitary.test.${process.pid}`;
  const signInStart = () => spawnSync(REG, ["query", SIGN_IN, "/v", label]).status === 0;

  it("the keeper takes its note and the sign-in start away once the task is gone", () => {
    const dataDir = scratchDir("held-gone-");
    writeFileSync(heldTaskFile(dataDir), '{"version":1,"start":"started"}');
    execFileSync(REG, ["add", SIGN_IN, "/v", label, "/d", "cmd.exe /c rem", "/f"]);
    const ran = runScript(heldTaskScript({ label, dataDir }));
    expect(ran.stderr).toBe("");
    expect(existsSync(heldTaskFile(dataDir))).toBe(false);
    expect(signInStart()).toBe(false);
  }, 60_000);

  it("a removal takes the sign-in start away by itself, and a task that is not queued is not held", async () => {
    execFileSync(REG, ["add", SIGN_IN, "/v", label, "/d", "cmd.exe /c rem", "/f"]);
    const held = windowsHeldStarts(process.env);
    await held.letGo(label);
    expect(signInStart()).toBe(false);
    expect(await held.read(label)).toBe("clear");
  }, 60_000);

  it.each([
    ["held", false],
    ["started", true],
  ])(
    "an update whose copy's start was %s is kept as gone back: %s",
    (start, blamed) => {
      const folder = scratchDir("held-update-");
      const at = {
        trial: join(folder, "trial.json"),
        claim: join(folder, "trial.claim"),
        previous: join(folder, "before-update"),
        back: join(folder, "went-back.json"),
        seconds: 0,
        heldStart: {
          note: heldTaskFile(folder),
          keep: heldTaskScript({ label, dataDir: folder }),
        },
      };
      mkdirSync(at.previous);
      writeFileSync(at.trial, "{}");
      writeFileSync(at.claim, "{}");
      writeFileSync(at.heldStart.note, `{"version":1,"start":"${start}"}`);
      runScript(windowsWatcherScript(at, { restore: [], remove: [], commands: [] }));
      expect(existsSync(at.trial)).toBe(false);
      expect(existsSync(at.previous)).toBe(false);
      expect(existsSync(at.back)).toBe(blamed);
    },
    60_000,
  );
});
