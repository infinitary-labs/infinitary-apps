import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { BIN_DIR, channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { codexStandInRuntime, startCodexStandIn } from "../../../tests/helpers/codexDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { BrowserAnswer } from "../browser/crewmateCommands";
import type { CrewmateBrowser } from "../browser/taskBrowsers";
import { taskFeedback } from "../feedback/feedbackCommand";
import { crewmateJobEndWake, type JobExit, JobManager } from "../jobs/jobManager";
import { renderWake } from "../orchestrator/wakes";
import { initOverflowDir } from "../overflow";
import { catalogRefreshesSettled } from "../pi/modelRuntime";
import { createPiSessionFactory } from "../pi/session";
import { forkChildProcess } from "../sql/forkChildProcess";
import { readStops, taskStopsCommand } from "../tasks/taskStops";
import { AxiChannel, SHELL_CAP_ENV } from "./channel";

const fixture = channelFixture(bundleAxiProcess);

async function jobChannel(cwd: string, jobs: JobManager): Promise<AxiChannel> {
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(fixture.entry),
    binDir: BIN_DIR,
    version: "9.9.9-test",
    keysDir: join(cwd, "task-channel"),
    shellJobs: jobs,
  });
  fixture.channels.push(channel);
  return channel;
}

const piReply = it.each(["prompt", "steer"] as const);

// PR #3471 review and issue #3485: the real launcher leaves one click and one whole reply.
piReply("keeps the Pi job reply due until the provider answers the %s", async (delivery) => {
  const cwd = scratchDir("pi-app-command-job-");
  initOverflowDir(cwd);
  const result = deferred<JobExit>();
  const jobs = new JobManager({ onExit: result.resolve });
  const channel = await jobChannel(cwd, jobs);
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
  const waiting = deferred<void>();
  const replyInContext = deferred<string>();
  const answerFirst = deferred<void>();
  const answerWake = deferred<void>();
  let asked = false;
  const provider = await startCodexStandIn(async ({ raw }) => {
    if (delivery === "steer" && !asked) {
      asked = true;
      waiting.resolve();
      await answerFirst.promise;
    } else {
      replyInContext.resolve(raw);
      if (delivery === "steer") await answerWake.promise;
    }
    return { text: "I read the contribution guide.", stop: "complete" };
  });
  const model = { provider: "fm-codex-standin", id: "gpt-6.1-sol" };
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
    jobs.heardAppReplies(ownerId, [receipt.jobId]);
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
    jobs.heardAppReplies("another-task", [receipt.jobId]);
    expect(await run(click)).toMatchObject({
      kind: "done",
      exitCode: 1,
      output: expect.stringContaining(
        `The result of this command is still due from job ${receipt.jobId}.`,
      ),
    });
    expect(clicks).toBe(3);
    const runtime = await codexStandInRuntime(
      provider.url,
      join(cwd, "models"),
      model.provider,
      model.id,
    );
    const session = await createPiSessionFactory({
      agentDir: join(cwd, "pi"),
      heardAppReplies: (owner, ids) => jobs.heardAppReplies(owner, ids),
    }).open(codingSpec({ binding: { backend: "pi", runtime }, cwd, owner: ownerId, model }));
    try {
      if (delivery === "steer") {
        const turn = session.prompt("Read the pending contribution guide.");
        try {
          await waiting.promise;
          await session.steer(wake, undefined, "guide-ready", [receipt.jobId]);
          answerFirst.resolve();
          expect(await replyInContext.promise).toContain(`background job ${receipt.jobId}`);
          expect(await run(click)).toMatchObject({
            kind: "done",
            exitCode: 1,
            output: expect.stringContaining(`still due from job ${receipt.jobId}`),
          });
        } finally {
          answerFirst.resolve();
          answerWake.resolve();
          await turn;
        }
      } else {
        await session.prompt(wake, undefined, undefined, [receipt.jobId]);
        expect(await replyInContext.promise).toContain(`background job ${receipt.jobId}`);
      }
      expect(await run(click)).toMatchObject({ kind: "done", exitCode: 0 });
      expect(clicks).toBe(4);
    } finally {
      session.dispose();
      await session.closed();
    }
  } finally {
    jobs.disposeAll();
    await catalogRefreshesSettled();
    await provider.close();
  }
});

// PR #3471 review: the browser's 120-second build allowance outlasts the command worker's minute.
it("returns the original Pi browser reply after one minute", async () => {
  const cwd = scratchDir("pi-browser-build-");
  const result = deferred<JobExit>();
  const jobs = new JobManager({ onExit: result.resolve });
  const channel = await jobChannel(cwd, jobs);
  const entered = deferred<void>();
  const build = deferred<BrowserAnswer>();
  const browser: CrewmateBrowser = {
    navigate: async () => {
      entered.resolve();
      return build.promise;
    },
    act: async () => ({ text: "The guide is open." }),
    inspect: async () => ({ text: "The guide is open." }),
    capture: async () => ({ text: "No picture was requested." }),
    close: async () => ({ text: "The page closed." }),
    pages: async () => ({ text: "One page is open." }),
  };
  const ownerId = "task-building-guide";
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  try {
    const run = jobs.run({
      ownerId,
      cwd,
      command: "infinitary-browser-axi open http://127.0.0.1:5555 --start 'pnpm dev' --within 120",
      shell: channel.grant(ownerId, { browser }),
      backgroundOnAbort: true,
    });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(3_000);
    const receipt = await run;
    if (receipt.kind !== "job") throw new Error("The browser build should have a job receipt");
    await vi.advanceTimersByTimeAsync(116_999);
    build.resolve({ text: "Started the guide and opened its page." });
    expect(await result.promise).toMatchObject({
      jobId: receipt.jobId,
      exitCode: 0,
      tail: expect.stringContaining("Started the guide and opened its page."),
    });
  } finally {
    jobs.disposeAll();
  }
});

// Outside issues #1764 and #2737: a kept answer is output, not a BUSY failure.
it.each(["feedback", "stops"] as const)(
  "prints an earlier %s answer without running the new command",
  async (tool) => {
    const disk = deferred<void>();
    const taskDir = scratchDir("axi-kept-answer-");
    const channel = await fixture.openChannel(undefined, () => disk.promise);
    const lookups: string[] = [];
    const granted = channel.grant("task-a", {
      stops: taskStopsCommand(taskDir, Date.now),
      feedback: taskFeedback(
        {
          repository: "infinitary-labs/infinitary-apps",
          diagnostics: () => ({ unknownTask: "unassigned" }),
          held: async () => [],
          signedIn: () => false,
          searchIssues: async (_taskId, query) => {
            lookups.push(query);
            return [
              {
                number: 2737,
                title: "Raise the shell wait to 30 seconds",
                state: "open",
                comments: 1,
                reactions: 0,
              },
            ];
          },
          keep: () => {
            throw new Error("A search cannot keep a write");
          },
        },
        "task-a",
      ),
    });
    const command = `infinitary-${tool}-axi`;
    const args =
      tool === "feedback"
        ? ["similar", "shell wait"]
        : ["add", "--label", "Stop the preview", "kill 12345"];
    try {
      const first = await shell(granted, args, { [SHELL_CAP_ENV]: "1500" }, command);
      expect(first.exitCode).toBe(0);
      expect(decode(first.stdout)).toMatchObject({ running: args[0] });
      disk.resolve();
      const next =
        tool === "feedback"
          ? ["similar", "git hook"]
          : ["add", "--label", "Stop another preview", "kill 54321"];
      const earlier = await shell(granted, next, {}, command);
      expect(earlier.exitCode).toBe(0);
      expect(earlier.stdout).toContain(`Your earlier ${args[0]} finished`);
      if (tool === "feedback") {
        expect(earlier.stdout).toContain("Raise the shell wait to 30 seconds");
        expect(lookups).toEqual(["repo:infinitary-labs/infinitary-apps is:issue shell wait"]);
      } else {
        expect(earlier.stdout).toContain("added: s1");
        expect(readStops(taskDir).stops.map(({ label }) => label)).toEqual(["Stop the preview"]);
      }
    } finally {
      disk.resolve();
    }
  },
);
