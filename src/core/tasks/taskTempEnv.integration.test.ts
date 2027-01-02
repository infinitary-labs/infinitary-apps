import { existsSync, mkdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { socketScratchDir } from "../../../tests/helpers/scratchDirs";
import { cleanUp } from "../helper/cleanUp";
import { PlacedTasks } from "../helper/placedTasks";
import { removeOwnedTempFolder } from "./taskTemp";
import { taskTempEnv } from "./taskTempEnv";

// Intent: issue #4068's fix, docs/task-retention.md, "What its programs take as their temporary
// folder": the short name a Mac gives a task's folder lets a local socket open there, and goes
// with the task. The disk, the socket, the close and the removal are real; HOME is a scratch
// folder and the platform's name a stand-in.
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));
afterEach(() => vi.unstubAllEnvs());

/** A Mac account whose data folder has the real one's space, and a path too long for a socket. */
async function mac() {
  const home = realpathSync(socketScratchDir("inf-links-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("INFINITARY_TASK_TEMP_LINKS", "");
  const dataDir = join(home, "Library", "Application Support", "infinitary", "w".repeat(60));
  mkdirSync(dataDir, { recursive: true });
  const folders = new PlacedTasks(dataDir).ensure("b5d04b03");
  const link = (await taskTempEnv(folders.temp)).TMPDIR ?? "";
  expect(readlinkSync(link)).toBe(folders.temp);
  return { dataDir, folders, link };
}

function opens(path: string): Promise<true> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(path, () => server.close(() => resolve(true)));
  });
}

describe.skipIf(process.platform === "win32")("a task's short temporary folder name", () => {
  it("opens a socket its folder's own path is too long for, also once the link was made again", async () => {
    const at = await mac();
    await expect(opens(join(at.folders.temp, "server.sock"))).rejects.toThrow("EINVAL");
    await expect(opens(join(at.link, "server.sock"))).resolves.toBe(true);
    rmSync(dirname(at.link), { recursive: true });
    await taskTempEnv(at.folders.temp);
    await expect(opens(join(at.link, "server.sock"))).resolves.toBe(true);
  });

  it("goes as the task's close takes its folder", async () => {
    const at = await mac();
    const trash = join(at.dataDir, "trash");
    const remove = (dir: string) => rmSync(dir, { recursive: true });
    expect(await removeOwnedTempFolder(at.folders.root, trash, "task", remove)).toMatchObject({
      status: "removed",
    });
    expect(existsSync(at.folders.temp)).toBe(false);
    expect(() => readlinkSync(at.link)).toThrow("ENOENT");
  });

  it("goes with its folders once a home removes the computer", async () => {
    const at = await mac();
    await cleanUp({ dataDir: at.dataDir, background: null });
    expect(existsSync(at.folders.temp)).toBe(false);
    expect(existsSync(dirname(dirname(at.link)))).toBe(false);
  });
});
