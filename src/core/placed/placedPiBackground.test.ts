import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { api, model, placedWorldHooks, said, world } from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

placedWorldHooks({ now: Date.now, reset: () => {} });
vi.setConfig({ testTimeout: 15_000 });

// Outside issue #2737: the home asks the computer running the Pi shell to release the turn.
it("delivers a captain steer to Pi while its command still runs on the work computer", async () => {
  const at = await world(undefined, { jobs: true });
  const task = "t-work-shell";
  const signals = scratchDir("placed-pi-shell-");
  const entered = join(signals, "entered");
  const release = join(signals, "release");
  execFileSync("mkfifo", [release]);
  const command = `touch '${entered}'; read -r result < '${release}'; printf '%s\\n' "$result"`;
  const steer = "Keep running the checks and review the Windows failure now.";
  const outcome = "I am reviewing the Windows failure.";
  model([
    { tools: [{ name: "bash", args: { command } }] },
    { text: outcome },
    { text: "The checks passed." },
  ]);
  const requests = api.requests.length;
  const home = at.home();
  await at.start(task, "Run the release checks.");
  await expect.poll(() => existsSync(entered)).toBe(true);
  expect(at.runningJobs()).toBe(0);
  expect(await home.supervisor.steer.steerFromCrewmateTab(task, steer)).toEqual({ ok: true });
  await expect.poll(() => home.tasks.get(task)?.outcome).toBe(outcome);
  expect(at.ordered).toContain("inf:session:background");
  expect(said(api.requests[requests + 1])).toContain(steer);
  expect(at.runningJobs()).toBe(1);
  await promisify(execFile)(
    "bash",
    ["-c", 'printf "%s\\n" "Release checks passed." > "$1"', "bash", release],
    { timeout: 2_000 },
  );
  await expect.poll(() => home.tasks.get(task)?.outcome).toBe("The checks passed.");
  expect(said(api.requests.at(-1))).toContain("Release checks passed.");
  expect(at.runningJobs()).toBe(0);
});
