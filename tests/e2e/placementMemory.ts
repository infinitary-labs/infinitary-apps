import type { LaunchedApp } from "./launch";

/**
 * Real `process.getSystemMemoryInfo()` readings in KiB, as Electron gives
 * them, of computers with room for a standard task (0.5 processor, 2 GiB):
 *
 * - darwin: Electron 43.10.1 on a 64 GiB Mac mini, macOS's pressure level
 *   normal.
 * - linux: the hosted Windows lab's fresh Alpine machine's `/proc/meminfo`
 *   lines Electron reads on Linux (MemTotal, MemFree, MemAvailable,
 *   SwapTotal, SwapFree); `src/main/host/resourceMemory.test.ts` keeps the
 *   whole file.
 */
const READINGS = {
  darwin: { total: 67_108_864, free: 8_183_504, fileBacked: 8_749_296, purgeable: 68_560 },
  linux: {
    total: 8_131_120,
    free: 7_629_684,
    available: 7_730_372,
    swapTotal: 2_097_152,
    swapFree: 2_097_152,
  },
} satisfies Partial<Record<NodeJS.Platform, Partial<Electron.SystemMemoryInfo>>>;

function recorded() {
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "linux")
    throw new Error(`No recorded memory reading for ${platform}`);
  return READINGS[platform];
}

/**
 * The home reading's memory once the replay holds, in bytes from the
 * recorded KiB. On a Mac the reading also carries the runner's own inactive
 * and speculative pages: at the launch's stood-in normal pressure they can
 * only add free memory, so they are not part of the match.
 */
export function replayedMemory(): Record<string, number> {
  const reading: Partial<Electron.SystemMemoryInfo> = recorded();
  const fields = [
    ["totalBytes", reading.total],
    ["freeBytes", reading.free],
    ["availableBytes", reading.available],
    ["purgeableBytes", reading.purgeable],
    ["fileBackedBytes", reading.fileBacked],
  ] as const;
  const bytes: Record<string, number> = {};
  for (const [name, kib] of fields) if (kib !== undefined) bytes[name] = kib * 1024;
  return bytes;
}

/**
 * Override the isolated Electron process's memory input with this
 * platform's recorded reading, never product code or the runner's memory.
 * Pair it with `placementCpu.ts`'s available counters, and ask for a task
 * only once the home reads both (`homeReading`).
 */
export async function replayMemoryWithRoom(app: LaunchedApp): Promise<void> {
  await app.app.evaluate((_, reading) => {
    process.getSystemMemoryInfo = () => ({ ...reading }) as Electron.SystemMemoryInfo;
  }, recorded());
}

/**
 * A 64 GiB Mac mini's reading in KiB from the moment macOS warned about its
 * memory, kept with a start in the task record: almost no page free, and a
 * file cache that Automatic does not count at that level.
 */
const SHORT = { total: 67_108_864, free: 101_616, fileBacked: 9_330_640, purgeable: 0 };

/**
 * Override the isolated Electron process's memory input with the recorded
 * reading of a Mac short on memory, and answer it in the reading's bytes.
 * The level itself is the launch's `INFINITARY_MEMORY_PRESSURE`.
 */
export async function replayMemoryShort(app: LaunchedApp): Promise<Record<string, number>> {
  await app.app.evaluate((_, reading) => {
    process.getSystemMemoryInfo = () => ({ ...reading }) as Electron.SystemMemoryInfo;
  }, SHORT);
  return {
    totalBytes: SHORT.total * 1024,
    freeBytes: SHORT.free * 1024,
    purgeableBytes: SHORT.purgeable * 1024,
    fileBackedBytes: SHORT.fileBacked * 1024,
  };
}
