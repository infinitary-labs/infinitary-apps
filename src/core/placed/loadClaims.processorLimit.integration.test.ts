import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel, type TaskShell } from "../axi/channel";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { LoadLine } from "./loadLine";

// Issue #2993: exercise the native command and its channel on the recorded Mac reading
// used by loadLine.integration.test.ts, without touching the live line.
const reading: ResourceObservation = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 250,
  cpu: { logicalCpus: 10, idleFraction: 0.77 },
  memory: {
    totalBytes: 25_165_824 * 1024,
    freeBytes: 356_672 * 1024,
    purgeableBytes: 335_184 * 1024,
    fileBackedBytes: 6_852_624 * 1024,
  },
};
vi.setConfig({ testTimeout: 40_000 });
vi.mock("@shared/resourceReadTimeout", () => ({ RESOURCE_READ_TIMEOUT_MS: 60_000 }));

function run(shell: TaskShell, folder: string, processors: string, program: string) {
  const child: ChildProcessWithoutNullStreams = spawn(
    resolve(__dirname, "../../../resources/axi-bin/infinitary-load-axi"),
    [
      "run",
      "--processors",
      processors,
      "--memory-mib",
      "512",
      "--",
      process.execPath,
      "-e",
      program,
    ],
    { cwd: folder, env: hostEnv({ INFINITARY_LOAD_HOLD: "", ...shell.env }), stdio: "pipe" },
  );
  let output = "";
  let errors = "";
  child.stdout.on("data", (part) => {
    output += part.toString();
  });
  child.stderr.on("data", (part) => {
    errors += part.toString();
  });
  return {
    child,
    output: () => output,
    errors: () => errors,
    ended: once(child, "close").then(([code]) => code),
  };
}

it("refuses an oversized new command without a hold and admits a valid follower beside a running command", async () => {
  const folder = scratchDir("processor-claim-command-");
  const line = new LoadLine({ stateFile: join(folder, "load.json"), now: () => 0 });
  line.observe(reading, null);
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(await bundleAxiProcess()),
    binDir: resolve(__dirname, "../../../resources/axi-bin"),
    version: "9.9.9-test",
    keysDir: join(folder, "keys"),
  });
  const first = run(
    channel.grant("first", { load: line.forTask("first") }),
    folder,
    "1",
    "console.log('first running');process.stdin.resume();process.stdin.on('end',()=>process.exit(0))",
  );
  try {
    await expect.poll(first.output).toContain("first running");
    const oversized = run(
      channel.grant("oversized", { load: line.forTask("oversized") }),
      folder,
      "10",
      "console.log('should not run')",
    );
    expect(await oversized.ended).not.toBe(0);
    expect(oversized.errors()).toContain("Declare at most 8 processors; nothing started.");
    expect(oversized.output()).toBe("");
    expect(line.snapshot().runs).toHaveLength(1);
    const follower = run(
      channel.grant("follower", { load: line.forTask("follower") }),
      folder,
      "1",
      "console.log('follower running')",
    );
    expect(await follower.ended).toBe(0);
    expect(follower.output()).toContain("follower running");
    console.info(
      "Processor claim proof",
      JSON.stringify({
        refusal: oversized.errors(),
        first: first.output(),
        follower: follower.output(),
      }),
    );
  } finally {
    first.child.stdin.end();
    await first.ended;
    channel.close();
    line.dispose();
  }
});

it("keeps new commands in line until a reading, then refuses the oversized one and starts the fitting one", async () => {
  const folder = scratchDir("processor-claim-unread-");
  const line = new LoadLine({ stateFile: join(folder, "load.json"), now: () => 0 });
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(await bundleAxiProcess()),
    binDir: resolve(__dirname, "../../../resources/axi-bin"),
    version: "9.9.9-test",
    keysDir: join(folder, "keys"),
  });
  const oversized = run(
    channel.grant("oversized", { load: line.forTask("oversized") }),
    folder,
    "10",
    "console.log('should not run')",
  );
  let fitting: ReturnType<typeof run> | undefined;
  try {
    await expect.poll(() => line.snapshot().runs.length).toBe(1);
    fitting = run(
      channel.grant("fitting", { load: line.forTask("fitting") }),
      folder,
      "1",
      "console.log('fitting started')",
    );
    await expect.poll(() => line.snapshot().runs.length).toBe(2);
    expect(line.snapshot().runs.map((held) => held.taskId)).toEqual(["oversized", "fitting"]);
    line.observe(reading, null);
    expect(await oversized.ended).not.toBe(0);
    expect(oversized.errors()).toContain("Declare at most 8 processors; nothing started.");
    expect(oversized.output()).toBe("");
    expect(await fitting.ended).toBe(0);
    expect(fitting.output()).toContain("fitting started");
    console.info(
      "Deferred processor claim proof",
      JSON.stringify({ refusal: oversized.errors(), fitting: fitting.output() }),
    );
  } finally {
    channel.close();
    line.dispose();
    await oversized.ended;
    if (fitting) await fitting.ended;
  }
});
