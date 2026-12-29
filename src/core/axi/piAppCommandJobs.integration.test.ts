import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BIN_DIR, channelFixture } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { BrowserAnswer } from "../browser/crewmateCommands";
import type { CrewmateBrowser } from "../browser/taskBrowsers";
import { crewmateJobEndWake, type JobExit, JobManager } from "../jobs/jobManager";
import { renderWake } from "../orchestrator/wakes";
import { initOverflowDir } from "../overflow";
import { forkChildProcess } from "../sql/forkChildProcess";
import { AxiChannel } from "./channel";

const fixture = channelFixture(bundleAxiProcess);

// Outside issues #2737 and #3485: the real launcher leaves one click and one whole reply.
it("refuses repeats of a pending Pi job without losing its structured reply", async () => {
  const cwd = scratchDir("pi-app-command-job-");
  initOverflowDir(cwd);
  const result = deferred<JobExit>();
  const jobs = new JobManager({ onExit: result.resolve });
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(fixture.entry),
    binDir: BIN_DIR,
    version: "9.9.9-test",
    keysDir: join(cwd, "task-channel"),
    shellJobs: jobs,
  });
  fixture.channels.push(channel);
  const entered = deferred<void>();
  const answerClick = deferred<BrowserAnswer>();
  const click = "infinitary-browser-axi click @g1:e2";
  const read = "infinitary-browser-axi snapshot";
  const page = {
    title: "Starting a contribution",
    url: "http://127.0.0.1:5555/guide",
    refs: "g1",
    errors: 0,
    did: 'Clicked link "Contribution guide" [g1:e2].',
  };
  let clicks = 0;
  const browser: CrewmateBrowser = {
    act: async () => {
      clicks++;
      if (clicks !== 1) return { text: "The contribution guide is open.", page };
      entered.resolve();
      return answerClick.promise;
    },
    inspect: async () => ({ text: "Read the page.", page }),
    navigate: async () => ({ text: "Opened the guide.", page }),
    capture: async () => ({ text: "No picture was requested." }),
    close: async () => ({ text: "The page closed." }),
    pages: async () => ({ text: "One page is open." }),
  };
  const ownerId = "task-reading-guide";
  const run = (command: string, owner = ownerId, dir = cwd) =>
    jobs.run({
      ownerId: owner,
      cwd: dir,
      command,
      shell: channel.grant(owner, { browser }),
      backgroundOnAbort: true,
    });
  try {
    const runClick = run(click);
    await entered.promise;
    jobs.backgroundNow(ownerId);
    const receipt = await runClick;
    if (receipt.kind !== "job") throw new Error("The pending click should have a job receipt");
    expect(await run(click)).toMatchObject({
      kind: "done",
      exitCode: 1,
      output: expect.stringContaining(`This command is already running as job ${receipt.jobId}.`),
    });
    expect(clicks).toBe(1);
    expect(await run(read)).toMatchObject({ kind: "done", exitCode: 0 });
    expect(await run(click, "another-task")).toMatchObject({ kind: "done", exitCode: 0 });
    expect(await run(click, ownerId, scratchDir("another-working-folder-"))).toMatchObject({
      kind: "done",
      exitCode: 0,
    });

    const guide = readFileSync("CONTRIBUTING.md", "utf8");
    answerClick.resolve({ text: "Opened the guide.", page, body: guide });
    const end = await result.promise;
    const wake = renderWake(crewmateJobEndWake(end));
    expect(wake).toContain(`background job ${receipt.jobId}`);
    expect(wake).toContain("page:\n  title: Starting a contribution");
    expect(wake).toContain(guide.trimEnd());
    expect(await run(click)).toMatchObject({ kind: "done", exitCode: 0 });
    expect(clicks).toBe(4);
  } finally {
    jobs.disposeAll();
  }
});
