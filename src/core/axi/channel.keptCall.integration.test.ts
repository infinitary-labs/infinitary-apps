import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationAnswer, TaskIntegrations } from "../integrations";
import { forkChildProcess } from "../sql/forkChildProcess";
import { AxiChannel, type TaskShell } from "./channel";

/** The task channel for real, as in channel.test.ts: the launcher run by `sh`, the command process bundled and forked. */
vi.setConfig({ testTimeout: 30_000 });

const BIN_DIR = resolve(__dirname, "../../../resources/axi-bin");
let entry: string;
const channels: AxiChannel[] = [];

beforeAll(async () => {
  entry = await bundleAxiProcess();
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
  for (const channel of channels.splice(0)) channel.close();
});

function run(granted: TaskShell, args: string[]): Promise<{ stdout: string; exitCode: number }> {
  const env: NodeJS.ProcessEnv = {
    PATH: [...granted.path, process.env.PATH ?? ""].join(":"),
    HOME: process.env.HOME,
    ...granted.env,
  };
  return new Promise((done) => {
    execFile(
      "/bin/sh",
      ["-c", 'infinitary-integrations-axi "$@"', "sh", ...args],
      { env },
      (error, stdout) => {
        done({ stdout, exitCode: error ? Number((error as { code?: number }).code ?? 1) : 0 });
      },
    );
  });
}

// A call may wait on its server longer than the command's 60-second bound (an MCP server's own call limit): a shell with no limit of its own still gets its answer, on its next command.
it("keeps a call that outlasts the command's bound for the next command, never calling twice", async () => {
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(entry),
    binDir: BIN_DIR,
    version: "9.9.9-test",
    keysDir: join(scratchDir("infinitary-axi-kept-call-"), "task-channel"),
  });
  channels.push(channel);
  const entered = deferred<void>();
  const held = deferred<IntegrationAnswer>();
  const calls: unknown[][] = [];
  const integrations: TaskIntegrations = {
    list: async () => [],
    show: async () => ({ text: "No integration.", refused: "refused" }) as IntegrationAnswer,
    call: async (name, action, input) => {
      calls.push([name, action, input]);
      entered.resolve();
      return held.promise;
    },
  };
  const granted = channel.grant("task-a", { integrations });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const running = run(granted, ["call", "Aside", "exec", '{"command":"sleep 100"}']);
  await entered.promise;
  vi.advanceTimersToNextTimer();
  vi.useRealTimers();
  const first = await running;
  expect(first.exitCode).toBe(0);
  expect(decode(first.stdout)).toMatchObject({ running: "call" });

  // Another command while the call still runs answers BUSY and leaves the answer kept.
  // The command's wait counts from when it reaches the channel, so the clock
  // moves only once the launcher has had real time to get there.
  const realPause = globalThis.setTimeout;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const again = run(granted, []);
  // Its process's bound and its kept-answer wait are both pending once it has arrived.
  const pending = vi.getTimerCount();
  while (vi.getTimerCount() < pending + 2) await new Promise((pause) => realPause(pause, 20));
  await vi.advanceTimersByTimeAsync(59_500);
  vi.useRealTimers();
  const busy = await again;
  expect(busy.exitCode).toBe(1);
  expect(decode(busy.stdout)).toMatchObject({ code: "BUSY" });

  held.resolve({ text: "done after 100 seconds" });
  const next = await run(granted, []);
  expect(next.exitCode).toBe(0);
  expect(next.stdout).toContain("done after 100 seconds");
  expect(calls).toEqual([["Aside", "exec", { command: "sleep 100" }]]);
});
