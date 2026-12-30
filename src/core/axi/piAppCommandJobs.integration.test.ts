import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { BIN_DIR, channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { codexStandInRuntime, startCodexStandIn } from "../../../tests/helpers/codexDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { fakeCrewmate, intentOf, setup } from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { scriptedClaudeWorld } from "../../../tests/helpers/scriptedClaudeContract";
import {
  model as answerPi,
  api,
  MODEL,
  PROVIDER,
  runtime as piRuntime,
  placed,
  sessionHostHooks,
  TASK,
} from "../../../tests/helpers/sessionHostWorld";
import type { BrowserAnswer } from "../browser/crewmateCommands";
import type { CrewmateBrowser } from "../browser/taskBrowsers";
import { taskFeedback } from "../feedback/feedbackCommand";
import { hostEnv } from "../hostEnv";
import { crewmateJobEndWake, type JobExit, JobManager } from "../jobs/jobManager";
import { renderWake } from "../orchestrator/wakes";
import { initOverflowDir } from "../overflow";
import { catalogRefreshesSettled } from "../pi/modelRuntime";
import { createPiSessionFactory } from "../pi/session";
import { forkChildProcess } from "../sql/forkChildProcess";
import { readStops, taskStopsCommand } from "../tasks/taskStops";
import { AxiChannel, SHELL_CAP_ENV } from "./channel";

const fixture = channelFixture(bundleAxiProcess);
sessionHostHooks();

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

// PR #3471 repeat-guard review: the shell's lifetime is not the request's lifetime.
it.each(["inside the same job", "from another shell after a foreground answer"])(
  "allows a fresh browser snapshot %s",
  async (repeat) => {
    const cwd = scratchDir("pi-repeat-snapshot-");
    const end = deferred<JobExit>();
    const jobs = new JobManager({ onExit: end.resolve });
    const channel = await jobChannel(cwd, jobs);
    const entered = deferred<void>();
    const first = deferred<BrowserAnswer>();
    const snapshot = "infinitary-browser-axi snapshot";
    let snapshots = 0;
    const browser: CrewmateBrowser = {
      inspect: async () => {
        if (++snapshots > 1) return { text: "Release checks passed." };
        entered.resolve();
        return first.promise;
      },
      act: async () => ({ text: "Clicked the release check." }),
      navigate: async () => ({ text: "Opened the release check." }),
      capture: async () => ({ text: "No picture was requested." }),
      close: async () => ({ text: "The page closed." }),
      pages: async () => ({ text: "One page is open." }),
    };
    const ownerId = "task-reading-checks";
    const shell = channel.grant(ownerId, { browser });
    const run = (command: string) =>
      jobs.run({ ownerId, cwd, command, shell, backgroundOnAbort: true });
    const gate = join(cwd, "release");
    execFileSync("mkfifo", [gate], { env: hostEnv() });
    try {
      const inside = repeat === "inside the same job";
      const waiting = run(
        inside ? `${snapshot} && ${snapshot}` : `${snapshot} && read -r < release`,
      );
      await entered.promise;
      if (!inside) {
        first.resolve({ text: "Release checks are still running." });
        // Promotion takes the shell's current output; wait until the launcher printed the answer.
        await expect
          .poll(() => jobs.runningOutputs(ownerId)[0]?.text)
          .toContain("Release checks are still running.");
      }
      jobs.backgroundNow(ownerId);
      const receipt = await waiting;
      if (receipt.kind !== "job") throw new Error("The shell should still be running");
      if (inside) {
        first.resolve({ text: "Release checks are still running." });
        expect(await end.promise).toMatchObject({
          jobId: receipt.jobId,
          exitCode: 0,
          tail: expect.stringContaining("Release checks passed."),
        });
      } else {
        expect(receipt.tail).toContain("Release checks are still running.");
        expect(await run(snapshot)).toMatchObject({
          kind: "done",
          exitCode: 0,
          output: expect.stringContaining("Release checks passed."),
        });
        await promisify(execFile)("bash", ["-c", "printf '\\n' > release"], {
          cwd,
          env: hostEnv(),
          timeout: 2_000,
        });
        await end.promise;
      }
      expect(snapshots).toBe(2);
    } finally {
      first.resolve({ text: "Release checks are still running." });
      jobs.disposeAll();
    }
  },
);

const piReply = it.each(["prompt", "steer", "interrupted prompt"] as const);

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
  const resumedContext = deferred<string>();
  let requests = 0;
  const provider = await startCodexStandIn(async ({ raw }) => {
    requests += 1;
    if (delivery === "steer" && requests === 1) {
      waiting.resolve();
      await answerFirst.promise;
    } else if (delivery === "interrupted prompt" && requests === 2) {
      resumedContext.resolve(raw);
      await answerWake.promise;
    } else {
      replyInContext.resolve(raw);
      if (delivery === "steer") await answerWake.promise;
      if (delivery === "interrupted prompt") await answerFirst.promise;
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
    jobs.noteAppReplyDelivery(ownerId, { kind: "non-pi-input", ids: [receipt.jobId] });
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
    jobs.noteAppReplyDelivery("another-task", { kind: "non-pi-input", ids: [receipt.jobId] });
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
      noteAppReplyDelivery: (owner, delivery) => jobs.noteAppReplyDelivery(owner, delivery),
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
      } else if (delivery === "interrupted prompt") {
        // PR #3471 repeat-guard review: the saved reply is not queued a second time after Interrupt.
        const turn = session.prompt(wake, undefined, undefined, [receipt.jobId]);
        try {
          expect(await replyInContext.promise).toContain(`background job ${receipt.jobId}`);
          const stopped = session.abort();
          await Promise.all([stopped, turn]);
        } finally {
          answerFirst.resolve();
        }
        const next = session.prompt("Continue reading the contribution guide.");
        try {
          expect(await resumedContext.promise).toContain(`background job ${receipt.jobId}`);
          expect(await run(click)).toMatchObject({
            kind: "done",
            exitCode: 1,
            output: expect.stringContaining(`still due from job ${receipt.jobId}`),
          });
        } finally {
          answerWake.resolve();
          await next;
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

function heldBuildSnapshot() {
  const answer = deferred<BrowserAnswer>();
  const entered = deferred<void>();
  let snapshots = 0;
  const browser: CrewmateBrowser = {
    inspect: async () => {
      if (++snapshots > 1) return { text: "The build is now green." };
      entered.resolve();
      return answer.promise;
    },
    act: async () => ({ text: "Clicked the build." }),
    navigate: async () => ({ text: "Opened the build." }),
    capture: async () => ({ text: "No picture was requested." }),
    close: async () => ({ text: "The page closed." }),
    pages: async () => ({ text: "One page is open." }),
  };
  return {
    browser,
    command: "infinitary-browser-axi snapshot",
    entered: entered.promise,
    finish: () => answer.resolve({ text: "The build still has one check running." }),
    get snapshots() {
      return snapshots;
    },
  };
}

// PR #3471 repeat-guard review: a Claude conversation can take over a task with a Pi reply due.
it.each(["while Pi's job runs", "after Interrupt in Pi"])(
  "allows a repeat after switching to Claude on the work host %s",
  async (when) => {
    const cwd = scratchDir("pi-reply-to-claude-");
    const exit = deferred<JobExit>();
    const jobs = new JobManager({ onExit: exit.resolve });
    const channel = await jobChannel(cwd, jobs);
    const claude = await scriptedClaudeWorld();
    const snapshot = heldBuildSnapshot();
    const run = (pi: boolean) =>
      jobs.run({
        ownerId: TASK,
        cwd,
        command: snapshot.command,
        shell: channel.grant(TASK, { browser: snapshot.browser }),
        ...(pi ? { backgroundOnAbort: true as const } : {}),
      });
    try {
      const at = await placed({
        claude,
        noteAppReplyDelivery: (task, delivery) => jobs.noteAppReplyDelivery(task, delivery),
      });
      await at.open();
      const launched = run(true);
      await snapshot.entered;
      jobs.backgroundNow(TASK);
      const receipt = await launched;
      if (receipt.kind !== "job") throw new Error("The Pi shell should have a job receipt");
      const next = {
        ...at.spec,
        binding: { backend: "claude" as const },
        model: claude.model,
        fresh: true,
      };
      const interrupted = when === "after Interrupt in Pi";
      const openClaude = () =>
        at.order("inf:session:open", [{ orderId: "open:claude", task: TASK, spec: next }]);
      if (!interrupted) {
        await openClaude();
        expect(await run(false)).toMatchObject({
          kind: "done",
          exitCode: 1,
          output: expect.stringContaining(`already running as job ${receipt.jobId}`),
        });
      }
      snapshot.finish();
      const wake = renderWake(crewmateJobEndWake(await exit.promise));
      if (interrupted) {
        const request = api.nextRequest();
        api.answer((_request, response) => {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
        });
        await at.order("inf:session:prompt", [
          { orderId: "rows:pi-job-exit", task: TASK, text: wake, jobReplies: [receipt.jobId] },
        ]);
        expect((await request).raw).toContain("The build still has one check running.");
        await at.order("inf:session:abort", [{ orderId: "interrupt:pi", task: TASK }]);
        await at.ended(1);
        await openClaude();
      }
      expect(await run(false)).toMatchObject({
        kind: "done",
        exitCode: 1,
        output: expect.stringContaining(`still due from job ${receipt.jobId}`),
      });
      claude.answer({ text: "I received the build snapshot." });
      await at.order("inf:session:prompt", [
        {
          orderId: "rows:job-exit",
          task: TASK,
          text: wake,
          ...(interrupted ? {} : { jobReplies: [receipt.jobId] }),
        },
      ]);
      await at.ended(interrupted ? 2 : 1);
      expect(claude.served().at(-1)?.said).toContain("The build still has one check running.");
      expect(await run(false)).toMatchObject({
        kind: "done",
        exitCode: 0,
        output: expect.stringContaining("The build is now green."),
      });
      expect(snapshot.snapshots).toBe(2);
    } finally {
      snapshot.finish();
      jobs.disposeAll();
    }
  },
);

// PR #3471 repeat-guard review: local Claude must release the same job runner's guard too.
it.each(["while Pi's job runs", "after Interrupt in Pi"])(
  "allows a repeat after switching to Claude on the home %s",
  async (when) => {
    const cwd = scratchDir("home-pi-reply-to-claude-");
    const exit = deferred<JobExit>();
    const jobs = new JobManager({ onExit: exit.resolve });
    const channel = await jobChannel(cwd, jobs);
    const claude = await scriptedClaudeWorld();
    const pi = createPiSessionFactory({
      agentDir: join(cwd, "pi"),
      noteAppReplyDelivery: (owner, delivery) => jobs.noteAppReplyDelivery(owner, delivery),
    });
    const piModel = { provider: PROVIDER, id: MODEL };
    const snapshot = heldBuildSnapshot();
    const claudeName = `${claude.model.provider}/${claude.model.id}`;
    const { db, supervisor, tasks, sessionSpecs } = setup(fakeCrewmate(), {
      routedModel: piModel,
      movePick: (shape) => (shape.override_model_id === claudeName ? claude.model : undefined),
      alsoServes: ["claude"],
      bind: async (_account, provider) =>
        provider === claude.model.provider ? claude.binding : { backend: "pi", runtime: piRuntime },
      open: (spec) => {
        mkdirSync(spec.cwd, { recursive: true });
        return (spec.binding.backend === "claude" ? claude.factory : pi).open(spec);
      },
      heardNonPiAppReplies: (owner, ids) =>
        jobs.noteAppReplyDelivery(owner, { kind: "non-pi-input", ids }),
    });
    try {
      answerPi([{ text: "I will check the release build." }]);
      const initial = api.nextRequest();
      const { taskId } = await supervisor.intake.commission({
        title: "Check the release build",
        intent: intentOf("Read the current build status."),
      });
      await initial;
      const idle = () => vi.waitFor(() => expect(tasks.get(taskId)?.activity).toBe("idle"));
      await idle();
      const worktree = sessionSpecs[0]?.cwd;
      if (!worktree) throw new Error("The task did not open a working copy");
      const run = (origin: "pi" | "claude") =>
        jobs.run({
          ownerId: taskId,
          cwd: worktree,
          command: snapshot.command,
          shell: channel.grant(taskId, { browser: snapshot.browser }),
          ...(origin === "pi" ? { backgroundOnAbort: true as const } : {}),
        });
      const launched = run("pi");
      await snapshot.entered;
      jobs.backgroundNow(taskId);
      const receipt = await launched;
      if (receipt.kind !== "job") throw new Error("The Pi shell should have a job receipt");
      const stillDue = async () =>
        expect(await run("claude")).toMatchObject({
          kind: "done",
          exitCode: 1,
          output: expect.stringContaining(`still due from job ${receipt.jobId}`),
        });
      const interrupted = when === "after Interrupt in Pi";
      if (interrupted) {
        const request = api.nextRequest();
        api.answer((_request, response) => {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
        });
        snapshot.finish();
        expect(supervisor.watch.deliverJobEnd(await exit.promise)).toBe("kept");
        expect((await request).raw).toContain("The build still has one check running.");
        await supervisor.sessions.interruptCrewmate(taskId, "interrupt");
        await idle();
        await stillDue();
      }
      claude.answer({ text: "I read the build status." });
      expect(await supervisor.moves.switchModel(taskId, { model: claudeName })).toMatchObject({
        ok: true,
      });
      await vi.waitFor(() => expect(tasks.get(taskId)?.model).toBe(claudeName));
      if (interrupted) {
        await supervisor.steer.steerFromCrewmateTab(taskId, "Check the build again.");
      } else {
        snapshot.finish();
        const end = await exit.promise;
        await stillDue();
        expect(supervisor.watch.deliverJobEnd(end)).toBe("kept");
      }
      await vi.waitFor(() =>
        expect(claude.served().at(-1)?.said).toContain(
          interrupted ? "Check the build again." : "The build still has one check running.",
        ),
      );
      await idle();
      expect(await run("claude")).toMatchObject({
        kind: "done",
        exitCode: 0,
        output: expect.stringContaining("The build is now green."),
      });
      expect(snapshot.snapshots).toBe(2);
    } finally {
      snapshot.finish();
      jobs.disposeAll();
      await supervisor.disposeAll();
      db.close();
    }
  },
);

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
