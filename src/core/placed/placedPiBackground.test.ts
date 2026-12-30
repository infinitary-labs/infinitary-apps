import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import {
  api,
  gate,
  model,
  placedWorldHooks,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { shellAnswer, shellCommand } from "../../../tests/helpers/shellAnswers";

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

// PR #3471 review: a job exit can reach Pi while its turn on another computer is still running.
it("allows a repeat after a job reply is delivered into a running placed Pi turn", async () => {
  const at = await world(undefined, {
    jobs: true,
    taskChannel: await bundleAxiProcess(),
    leftovers: true,
  });
  const home = at.home();
  const task = "review-build-cleanup";
  const command = shellCommand("infinitary-stops-axi");
  const resume = gate();
  const start = api.requests.length;
  model([
    { tools: [{ ...command, args: { ...command.args, background: true } }] },
    { text: "I am checking which cleanup steps are still needed.", held: resume.held },
    { tools: [command] },
    { text: "There are no cleanup steps." },
  ]);
  try {
    await at.start(task, "Review the cleanup steps for the build.");
    await expect.poll(() => api.requests.length).toBe(start + 2);
    const queued = () => home.inbox.allFor(task).find(({ facts }) => facts?.kind === "job-exit");
    await expect.poll(queued).toMatchObject({
      deliveredAt: null,
      facts: { kind: "job-exit", exitCode: 0, tail: expect.stringContaining("stops: 0 stops") },
    });
    const facts = queued()?.facts;
    if (facts?.kind !== "job-exit") throw new Error("The work host did not queue a job exit.");
    await home.supervisor.watch.sweepTaskLane(task, Date.now());
    expect(at.ordered).toContain("inf:session:steer");
    resume.open();
    await expect.poll(() => home.tasks.get(task)?.outcome).toBe("There are no cleanup steps.");
    expect(said(api.requests[start + 2])).toContain(`background job ${facts.jobId}`);
    expect(shellAnswer(api.requests[start + 3])).toMatchObject({
      exit: 0,
      output: expect.stringContaining("stops: 0 stops"),
    });
  } finally {
    resume.open();
  }
});

// PR #3471 review: a work host keeps the guard until Pi actually hears the queued result.
it("allows the same app command on a placed Pi session only after its job reply reaches the model", async () => {
  const at = await world(undefined, {
    jobs: true,
    taskChannel: await bundleAxiProcess(),
    leftovers: true,
  });
  const home = at.home();
  const task = "read-build-cleanup";
  const command = shellCommand("infinitary-stops-axi");
  const resume = gate();
  const requests = api.requests.length;
  model([
    { tools: [{ ...command, args: { ...command.args, background: true } }] },
    { tools: [command], held: resume.held },
    { text: "Waiting for the cleanup list." },
    { tools: [command] },
    { text: "There are no cleanup steps." },
  ]);
  try {
    await at.start(task, "List the cleanup steps for the build.");
    const queued = () => home.inbox.allFor(task).find(({ facts }) => facts?.kind === "job-exit");
    await expect.poll(queued).toMatchObject({
      deliveredAt: null,
      facts: { kind: "job-exit", exitCode: 0, tail: expect.stringContaining("stops: 0 stops") },
    });
    const facts = queued()?.facts;
    if (facts?.kind !== "job-exit") throw new Error("The work host did not queue a job exit.");
    resume.open();
    await expect.poll(() => home.tasks.get(task)?.outcome).toBe("There are no cleanup steps.");
    expect(shellAnswer(api.requests[requests + 2])).toMatchObject({
      exit: 1,
      output: expect.stringContaining(
        `The result of this command is still due from job ${facts.jobId}.`,
      ),
    });
    expect(said(api.requests[requests + 3])).toContain(`background job ${facts.jobId}`);
    expect(shellAnswer(api.requests[requests + 4])).toMatchObject({
      exit: 0,
      output: expect.stringContaining("stops: 0 stops"),
    });
  } finally {
    resume.open();
  }
});
