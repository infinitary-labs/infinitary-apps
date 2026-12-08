import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";
import { settingFrom } from "@shared/envSettings";
import { type ResourceGpu, resourceGpuSchema } from "@shared/resources";

const execFileAsync = promisify(execFile);
/** `nvidia-smi` answered in 27 ms on the RTX 4090 computer this was measured on. */
const READ_MS = 1_000;
const READ_BYTES = 64 * 1024;
const MIB = 1024 ** 2;

function valid(devices: ResourceGpu[]): ResourceGpu[] | null {
  return devices.length > 0 && devices.every((gpu) => resourceGpuSchema.safeParse(gpu).success)
    ? devices
    : null;
}

/**
 * One line per NVIDIA device from
 * `nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits`:
 * percent, then MiB used and MiB total. Any line it does not read as that voids the whole list,
 * since a missing device would understate the computer.
 */
export function gpusFromNvidiaSmi(text: string): ResourceGpu[] | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const devices: ResourceGpu[] = [];
  for (const line of lines) {
    const match = /^(\d{1,3}),\s*(\d+),\s*(\d+)$/.exec(line);
    if (!match) return null;
    const percent = Number(match[1]);
    if (percent > 100) return null;
    devices.push({
      utilization: percent / 100,
      memoryUsedBytes: Number(match[2]) * MIB,
      memoryTotalBytes: Number(match[3]) * MIB,
    });
  }
  return valid(devices);
}

async function run(file: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(file, args, {
      encoding: "utf8",
      timeout: READ_MS,
      maxBuffer: READ_BYTES,
      env: hostEnv(),
      windowsHide: true,
    });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * The program a development or end-to-end run stands in for `nvidia-smi` with
 * INFINITARY_NVIDIA_SMI, so a journey reads a known answer on a runner with no
 * NVIDIA card. A packaged build always runs `nvidia-smi`.
 */
export function nvidiaSmiStandIn(
  env: Readonly<Record<string, string | undefined>>,
  packaged: boolean,
): string | undefined {
  return packaged ? undefined : settingFrom(env, "NVIDIA_SMI")?.trim() || undefined;
}

/** This computer's graphics devices; null where none is readable. Only NVIDIA devices on Linux are read. */
export async function readResourceGpus(command = "nvidia-smi"): Promise<ResourceGpu[] | null> {
  const platform = hostPlatform();
  if (platform === "linux") {
    const text = await run(command, [
      "--query-gpu=utilization.gpu,memory.used,memory.total",
      "--format=csv,noheader,nounits",
    ]);
    return text === null ? null : gpusFromNvidiaSmi(text);
  }
  return null;
}
