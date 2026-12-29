import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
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
it.each(["abort", "safe stop", "steer"] as const)(
  "Pi releases a pending shell on %s before the foreground timer fires",
  async (action) => {
    const root = scratchDir("pi-shell-background-");
    const release = join(root, "release");
    execFileSync("mkfifo", [release]);
    const command = `printf 'Waiting for the test result\\n'; read -r result < release; printf '%s\\n' "$result"`;
    const done = deferred<JobExit>();
    const jobs = new JobManager({ onExit: done.resolve });
    const provider = "fm-codex-standin";
    const model = "gpt-6.1-sol";
    let turns = 0;
    const service = await startCodexStandIn(() =>
      ++turns === 1
        ? { call: { name: "bash", arguments: { command } } }
        : { text: "The instructions reached me.", stop: "complete" },
    );
    const runtime = await codexStandInRuntime(service.url, join(root, "models"), provider, model);
    const session = await createPiSessionFactory({
      agentDir: join(root, "pi"),
      runBash: (input) => jobs.run(input),
      backgroundBash: (owner) => jobs.backgroundNow(owner),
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
    try {
      const readyBy = Date.now() + 5_000;
      const shellOutput = () => jobs.runningOutputs("issue-2737");
      while (shellOutput()[0]?.text !== "Waiting for the test result\n" && Date.now() < readyBy)
        await new Promise((resolve) => setImmediate(resolve));
      expect(shellOutput()).toEqual([{ text: "Waiting for the test result\n" }]);
      const steer = "Report the result without waiting here.";
      if (action === "steer") await session.steer(steer);
      const wait =
        action === "abort"
          ? session.abort()
          : action === "safe stop"
            ? session.stopSafely?.()
            : session.backgroundCommands?.();
      expect(wait).toBeDefined();
      expect(jobs.runningJobCount("issue-2737")).toBe(1);
      await wait;
      await prompt;
      if (action === "steer") {
        expect(service.requests.at(-1)?.raw).toContain(steer);
        expect(service.requests[0]?.raw).toContain(
          "Never poll a background job with sleep, pgrep or an until-loop",
        );
      }
      vi.advanceTimersByTime(SYNC_CAP_MS);
      writeFileSync(release, "The test suite passed.\n");
      expect(await done.promise).toMatchObject({
        ownerId: "issue-2737",
        exitCode: 0,
        tail: "Waiting for the test result\nThe test suite passed.",
      });
    } finally {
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
