import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { codexStandInRuntime, startCodexStandIn } from "../../../tests/helpers/codexDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type JobExit, JobManager, SYNC_CAP_MS } from "../jobs/jobManager";
import { catalogRefreshesSettled } from "./modelRuntime";
import { crewmateBackendNote } from "./piResources";
import { createPiSessionFactory } from "./session";

// Outside issue #2737: run the real Pi SDK and event bash with the same disposable shell for each stop.
it.each(["abort", "safe stop", "quick guidance", "slow guidance", "unread guidance"] as const)(
  "Pi keeps the shell result on %s",
  async (action) => {
    const root = scratchDir("pi-shell-background-");
    const release = join(root, "release");
    execFileSync("mkfifo", [release]);
    const command = `printf 'Waiting for the test result\\n'; read -r result < release; printf '%s\\n' "$result"`;
    const early = action === "unread guidance";
    const later = join(root, "next-result");
    if (early) execFileSync("mkfifo", [later]);
    const done = deferred<JobExit>();
    const exits: JobExit[] = [];
    const jobs = new JobManager({
      onExit: (exit) => {
        exits.push(exit);
        done.resolve(exit);
      },
    });
    const provider = "fm-codex-standin";
    const model = "gpt-6.1-sol";
    let turns = 0;
    const requested = deferred<void>();
    const reply = deferred<void>();
    const guidanceRead = deferred<void>();
    const nextReply = deferred<void>();
    const service = await startCodexStandIn(async () => {
      if (++turns === 1) {
        requested.resolve();
        if (early) await reply.promise;
        return { call: { name: "bash", arguments: { command } } };
      }
      if (early && turns === 2) {
        guidanceRead.resolve();
        await nextReply.promise;
        return {
          call: {
            name: "bash",
            arguments: {
              command: `printf 'Checking the summary\\n'; read -r result < next-result; printf '%s\\n' "$result"`,
            },
          },
        };
      }
      return { text: "The instructions reached me.", stop: "complete" };
    });
    const runtime = await codexStandInRuntime(service.url, join(root, "models"), provider, model);
    const session = await createPiSessionFactory({
      agentDir: join(root, "pi"),
      runBash: (input) => jobs.run(input),
      backgroundBash: (owner, canRelease) =>
        canRelease ? jobs.backgroundAfterGuidance(owner, canRelease) : jobs.backgroundNow(owner),
    }).open(
      codingSpec({
        binding: { backend: "pi", runtime },
        cwd: root,
        owner: "issue-2737",
        model: { provider, id: model },
        instructions: crewmateBackendNote("pi"),
        recordDir: join(root, "record"),
      }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const prompt = session.prompt("Run the test suite and read its result.");
    const steer = "Report the result when the test has finished.";
    const shellOutput = () => jobs.runningOutputs("issue-2737");
    const readOutput = async (text: string) => {
      const readyBy = Date.now() + 5_000;
      while (!shellOutput().some((output) => output.text === text) && Date.now() < readyBy)
        await new Promise((resolve) => setImmediate(resolve));
      expect(shellOutput()).toContainEqual({ text });
    };
    try {
      if (early) {
        await requested.promise;
        expect(shellOutput()).toEqual([]);
        await session.steer(steer);
        await session.backgroundCommands?.(true);
        await vi.advanceTimersByTimeAsync(2_000);
        reply.resolve();
      }
      await readOutput("Waiting for the test result\n");
      const guiding = early || action === "quick guidance" || action === "slow guidance";
      if (guiding && !early) await session.steer(steer);
      const wait = early
        ? undefined
        : action === "abort"
          ? session.abort()
          : action === "safe stop"
            ? session.stopSafely?.()
            : session.backgroundCommands?.(true);
      if (!early) expect(wait).toBeDefined();
      const completeInForeground = action === "safe stop" || action === "quick guidance";
      if (action !== "abort") {
        await vi.advanceTimersByTimeAsync(action === "safe stop" ? 1_000 : 999);
        expect(jobs.runningJobCount("issue-2737")).toBe(0);
      }
      if (!completeInForeground) {
        if (guiding) await vi.advanceTimersByTimeAsync(1);
        expect(jobs.runningJobCount("issue-2737")).toBe(1);
        await wait;
        if (!early) await prompt;
      }
      writeFileSync(release, "The test suite passed.\n");
      if (early) {
        await done.promise;
        await guidanceRead.promise;
        expect(service.requests[1]?.raw).toContain(steer);
        await session.steer("The report goes in the change description.");
        nextReply.resolve();
        await readOutput("Checking the summary\n");
        await vi.advanceTimersByTimeAsync(1_000);
        expect(jobs.runningJobCount("issue-2737")).toBe(0);
        writeFileSync(later, "The summary is ready.\n");
      }
      await wait;
      await prompt;
      if (guiding) {
        expect(service.requests.at(-1)?.raw).toContain(steer);
        expect(service.requests[0]?.raw).toContain(
          "Never poll a background job with sleep, pgrep or an until-loop",
        );
      }
      if (early) {
        expect(readFileSync(String(session.recordPath()), "utf8")).toContain(
          "The summary is ready.",
        );
        expect(exits).toHaveLength(1);
      }
      if (completeInForeground) {
        // The update's next step disposes the runner. The result must already be in Pi's record.
        jobs.disposeAll();
        await vi.advanceTimersByTimeAsync(SYNC_CAP_MS);
        expect(readFileSync(String(session.recordPath()), "utf8")).toContain(
          "The test suite passed.",
        );
        expect(exits).toEqual([]);
      } else {
        expect(await done.promise).toMatchObject({
          ownerId: "issue-2737",
          exitCode: 0,
          tail: "Waiting for the test result\nThe test suite passed.",
        });
      }
    } finally {
      reply.resolve();
      nextReply.resolve();
      vi.useRealTimers();
      jobs.disposeAll();
      session.dispose();
      await session.closed();
      await prompt.catch(() => undefined);
      await catalogRefreshesSettled();
      await service.close();
    }
  },
);
