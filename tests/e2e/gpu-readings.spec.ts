import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { RESOURCE_MAX_AGE_MS } from "../../src/shared/resources";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { computerReading, homeReading } from "./placementCpu";
import { endRunWork, user, work } from "./runWork";

/**
 * GPU readings on the shared computers.resources feed, Linux only.
 * Fixture: a stand-in `nvidia-smi` printing two lines in its CSV format; the figures are
 * replay data, not a capture. The real app reads it through its host probe, and a paired
 * work app, started as `<app> work run`, reads it through its own host probe.
 * Signal: both computers' readings carry the devices; once the program stops answering,
 * both eventually read fresh with no devices (each poll waits up to 40 s). The 10 s expiry
 * limit itself is owned by the clock-driven tests in resourceSampler.test.ts and
 * computerResources.test.ts.
 * Prerequisites: Linux (the only platform that reads graphics devices) and a virtual
 * display where there is none; no NVIDIA card, account or sign-in.
 */
test.skip(process.platform !== "linux", "Graphics devices are read only on Linux.");

const OUTPUT = "37, 5120, 24564\n3, 410, 8192\n";
const DEVICES = [
  { utilization: 0.37, memoryUsedBytes: 5120 * 1024 ** 2, memoryTotalBytes: 24564 * 1024 ** 2 },
  { utilization: 0.03, memoryUsedBytes: 410 * 1024 ** 2, memoryTotalBytes: 8192 * 1024 ** 2 },
];

let app: LaunchedApp | undefined;
test.afterEach(async () => {
  await endRunWork();
  await app?.close();
  app = undefined;
});

test("the home and a paired computer both report graphics use, and drop it once unreadable", async () => {
  test.setTimeout(240_000);
  const bin = scratchDir("infinitary-e2e-nvidia-smi-");
  const answer = join(bin, "answer");
  const program = join(bin, "nvidia-smi");
  writeFileSync(answer, OUTPUT);
  writeFileSync(program, `#!/bin/sh\ncat "${answer}" 2>/dev/null || exit 1\n`);
  chmodSync(program, 0o755);

  app = await launchApp({ env: { INFINITARY_NVIDIA_SMI: program } });
  const launched = app;
  const invite = await launched.page.evaluate(() =>
    window.infinitary.devices.invite({ kind: "work" }),
  );
  const worker = user();
  const env = { ...worker.env, INFINITARY_NVIDIA_SMI: program };
  // The real home refuses a work app run as its own user, so the join names another user
  // as basis-placement.spec.ts does; the work app that then runs is the real one.
  const joined = await joinHome({
    text: invite.link,
    dataDir: worker.dataDir,
    io: { say: () => {}, ask: async () => "yes" },
    device: { name: "Linux box", user: { name: "builder", uid: (process.getuid?.() ?? 0) + 1000 } },
    timeoutMs: 5_000,
  });
  if (!joined.ok) throw new Error(joined.reason);
  work(["run"], env);
  const pairedId = async () =>
    (
      await launched.page.evaluate(() => window.infinitary.plugins.read("computers.resources", {}))
    ).computers.find((row) => row.computerId !== null)?.computerId;
  await expect.poll(pairedId, { timeout: 90_000 }).toEqual(expect.any(String));
  const deviceId = (await pairedId()) ?? "";
  for (const read of [() => homeReading(launched), () => computerReading(launched, deviceId)]) {
    await expect
      .poll(read, { timeout: 90_000 })
      .toMatchObject({ status: "fresh", observation: { gpus: DEVICES } });
  }

  rmSync(answer);
  for (const read of [() => homeReading(launched), () => computerReading(launched, deviceId)]) {
    // Fresh with no devices: the rest of the reading stays, the stale devices go.
    await expect
      .poll(
        async () => {
          const reading = await read();
          if (reading?.status !== "fresh") return "not fresh";
          return reading.observation.status === "sampled" && reading.observation.gpus === undefined
            ? "no devices"
            : "devices";
        },
        { timeout: RESOURCE_MAX_AGE_MS * 4 },
      )
      .toBe("no devices");
  }
});
