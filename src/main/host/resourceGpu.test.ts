import * as platform from "@core/platform";

/** Stands in for the program, the only thing a test machine may lack; `answer.stdout` null is a failed run. */
const { spawned, answer } = vi.hoisted(() => ({
  spawned: [] as string[],
  answer: { stdout: null as string | null },
}));
vi.mock("node:child_process", async () => {
  const { promisify: custom } = await import("node:util");
  const execFile = Object.assign(() => undefined, {
    [custom.custom]: async (file: string) => {
      spawned.push(file);
      if (answer.stdout === null) throw new Error("not installed");
      return { stdout: answer.stdout, stderr: "" };
    },
  });
  return { execFile };
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { gpusFromNvidiaSmi, nvidiaSmiStandIn, readResourceGpus } from "./resourceGpu";

/** GPU use and GPU memory per computer. Fixtures are `nvidia-smi` lines as an RTX 4090 computer printed them. */
describe("gpusFromNvidiaSmi", () => {
  it("reads use and memory in MiB as bytes", () => {
    expect(gpusFromNvidiaSmi("34, 3100, 24564\n")).toEqual([
      { utilization: 0.34, memoryUsedBytes: 3100 * 1024 ** 2, memoryTotalBytes: 24564 * 1024 ** 2 },
    ]);
  });

  it("keeps one entry per device", () => {
    expect(
      gpusFromNvidiaSmi("0, 2518, 24564\n100, 24564, 24564\n")?.map((g) => g.utilization),
    ).toEqual([0, 1]);
  });

  it.each([
    ["empty", ""],
    ["not supported", "[N/A], [N/A], [N/A]\n"],
    ["use past 100", "101, 10, 20\n"],
    ["memory used past total", "5, 30, 20\n"],
    ["one bad line among good", "5, 10, 20\nNo devices were found\n"],
  ])("returns nothing for %s rather than a partial list", (_name, text) => {
    expect(gpusFromNvidiaSmi(text)).toBeNull();
  });
});

/** Only Linux reads graphics devices, so no other platform may so much as start the query. */
describe("readResourceGpus", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    spawned.length = 0;
  });

  it("runs nvidia-smi on Linux and parses its answer", async () => {
    vi.spyOn(platform, "hostPlatform").mockReturnValue("linux");
    answer.stdout = "34, 3100, 24564\n";
    expect(await readResourceGpus()).toEqual([
      { utilization: 0.34, memoryUsedBytes: 3100 * 1024 ** 2, memoryTotalBytes: 24564 * 1024 ** 2 },
    ]);
    expect(spawned).toEqual(["nvidia-smi"]);
  });

  it("reads nothing, and no GPU, when nvidia-smi fails on Linux", async () => {
    vi.spyOn(platform, "hostPlatform").mockReturnValue("linux");
    answer.stdout = null;
    expect(await readResourceGpus()).toBeNull();
  });

  it.each(["darwin", "win32"] as const)("starts no command on %s", async (name) => {
    vi.spyOn(platform, "hostPlatform").mockReturnValue(name);
    answer.stdout = "34, 3100, 24564\n";
    expect(await readResourceGpus()).toBeNull();
    expect(spawned).toEqual([]);
  });
});

describe("nvidiaSmiStandIn", () => {
  it("names the program a development run gives and never a packaged build's", () => {
    const env = { INFINITARY_NVIDIA_SMI: "/tmp/nvidia-smi" };
    expect(nvidiaSmiStandIn(env, false)).toBe("/tmp/nvidia-smi");
    expect(nvidiaSmiStandIn(env, true)).toBeUndefined();
    expect(nvidiaSmiStandIn({}, false)).toBeUndefined();
  });

  it("runs the stand-in in place of nvidia-smi", async () => {
    vi.spyOn(platform, "hostPlatform").mockReturnValue("linux");
    answer.stdout = "5, 10, 20\n";
    await readResourceGpus("/tmp/nvidia-smi");
    expect(spawned).toEqual(["/tmp/nvidia-smi"]);
  });
});
