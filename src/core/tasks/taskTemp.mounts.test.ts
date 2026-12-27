import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { removeTaskLeftovers } from "./taskLeftovers";
import { provisionTaskTemp, removeOwnedTempFolder } from "./taskTemp";

type Reading = {
  rootDevice: number;
  dirs: Record<string, number>;
  files: Record<string, number>;
  point?: string;
};

const machine = vi.hoisted(() => ({
  platform: "linux" as NodeJS.Platform,
  devices: new Map<string, number>(),
  list: undefined as string | undefined,
}));

vi.mock("../platform", async (load) => ({
  ...(await load<typeof import("../platform")>()),
  hostPlatform: () => machine.platform,
}));
vi.mock("../plainFs", async (load) => {
  const actual = await load<typeof import("../plainFs")>();
  return {
    ...actual,
    lstat: async (path: string) => {
      const stat = await actual.lstat(path);
      const dev = machine.devices.get(path);
      return dev === undefined ? stat : Object.assign(stat, { dev });
    },
    realpath: async (path: string) => linuxPath(await actual.realpath(path)),
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      if (args[0] !== "/proc/self/mountinfo") return actual.readFile(...args);
      return machine.list === undefined
        ? Promise.reject(Object.assign(new Error("permission denied"), { code: "EACCES" }))
        : Promise.resolve(machine.list);
    },
  };
});

const BASE_LINES = [
  "18 17 0:20 / / rw - overlay none rw,size=536870912k",
  "20 18 0:21 / /dev rw,nosuid - dev none rw,mode=0755",
  "24 20 0:25 / /dev/shm rw,nosuid,noexec - tmpfs none rw,size=33554432k,mode=1777,huge=always",
];
const NAMESPACE_MOUNT = "344 343 0:5 net:[4026545549] /run/netns/foo rw shared:86 - nsfs nsfs rw";
const DOCKER_DESKTOP_MOUNT = String.raw`3196 80 0:172 / /Docker/host rw,noatime - 9p C:\134Program\040Files\134Docker\134Docker\134resources rw,aname=drvfs;path=C:\Program Files\Docker\Docker\resources;symlinkroot=/mnt/,cache=5,access=client,msize=65536,trans=fd,rfd=3,wfd=3`;
const ORDINARY: Reading = {
  rootDevice: 20,
  dirs: { answers: 20 },
  files: { "answers/log.txt": 18, "download.zip": 18 },
};
const OTHER_DISK: Reading = {
  rootDevice: 20,
  dirs: { volume: 47 },
  files: { "volume/precious.txt": 47 },
  point: "748 731 0:47 / TEMP/volume rw - tmpfs none rw",
};
const SAME_DISK: Reading = {
  rootDevice: 25,
  dirs: { volume: 25 },
  files: { "volume/precious.txt": 25 },
  point:
    "751 731 0:25 /outside TEMP/volume rw,nosuid,noexec - tmpfs none rw,size=33554432k,mode=1777,huge=always",
};
const SINGLE_FILE: Reading = {
  rootDevice: 25,
  dirs: {},
  files: { "mounted.txt": 25 },
  point:
    "754 731 0:25 /outside/precious.txt TEMP/mounted.txt rw,nosuid,noexec - tmpfs none rw,size=33554432k,mode=1777,huge=always",
};
const SPACED: Reading = {
  rootDevice: 25,
  dirs: { "my volume": 25 },
  files: { "my volume/precious.txt": 25 },
  point:
    "756 731 0:25 /outside TEMP/my\\040volume rw,nosuid,noexec - tmpfs none rw,size=33554432k,mode=1777,huge=always",
};
const MOUNT_AT_ROOT: Reading = {
  rootDevice: 25,
  dirs: {},
  files: { "precious.txt": 25 },
  point:
    "760 731 0:25 /outside TEMP rw,nosuid,noexec - tmpfs none rw,size=33554432k,mode=1777,huge=always",
};
const SAME_DEVICE_FILES: Reading = { rootDevice: 25, dirs: {}, files: { "download.zip": 25 } };
const NEIGHBOUR: Reading = {
  ...SAME_DEVICE_FILES,
  point:
    "751 731 0:25 /outside TEMP-other/volume rw,nosuid,noexec - tmpfs none rw,size=33554432k,mode=1777,huge=always",
};
const UNVERIFIED = "the temporary folder could not be verified";
const PAYLOAD = "keep me";

function linuxPath(path: string): string {
  return process.platform === "win32" ? `/${path.replaceAll("\\", "/")}` : path;
}

function laidOut(
  reading: Reading,
  options: { link?: boolean; parent?: string; extraMounts?: readonly string[] } = {},
) {
  const root = scratchDir("infinitary-task-temp-mounts-");
  const parent = join(root, options.parent ?? "real");
  const alias = join(root, "linked");
  mkdirSync(parent);
  if (options.link) symlinkSync(parent, alias, "junction");
  const folder = join(options.link ? alias : parent, "task");
  const temp = join(folder, "temp");
  provisionTaskTemp(folder);
  machine.devices.set(folder, reading.rootDevice);
  machine.devices.set(temp, reading.rootDevice);
  for (const [name, device] of Object.entries(reading.dirs)) {
    mkdirSync(join(temp, name), { recursive: true });
    machine.devices.set(join(temp, name), device);
  }
  for (const [name, device] of Object.entries(reading.files)) {
    writeFileSync(join(temp, name), PAYLOAD);
    machine.devices.set(join(temp, name), device);
  }
  const canonical = linuxPath(realpathSync(temp)).replaceAll(
    /[\\ \t\n]/g,
    (char) => `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`,
  );
  const points = [...BASE_LINES, ...(options.extraMounts ?? [])];
  if (reading.point) points.push(reading.point.replace("TEMP", () => canonical));
  machine.list = `${points.join("\n")}\n`;
  return { folder, temp, trash: join(root, "trash") };
}

const PASSES = {
  close: ({ folder, trash }: ReturnType<typeof laidOut>) =>
    removeOwnedTempFolder(folder, trash, "task", () => {}),
  weekly: ({ folder, trash }: ReturnType<typeof laidOut>) =>
    removeTaskLeftovers(folder, trash, "task", new Set(), () => {}),
};

beforeEach(() => {
  machine.platform = "linux";
  machine.devices.clear();
});

describe.each(["close", "weekly"] as const)(
  "issue 1728: the %s cleanup of a temporary folder",
  (pass) => {
    it("removes ordinary files whose layered disk numbers files and folders apart", async () => {
      const at = laidOut(ORDINARY);
      await PASSES[pass](at);
      expect(existsSync(at.temp)).toBe(false);
    });

    it.each([
      ["a network namespace mount", NAMESPACE_MOUNT],
      ["a Docker Desktop mount with unescaped spaces in its options", DOCKER_DESKTOP_MOUNT],
    ])("removes ordinary files when the list also contains %s", async (_what, line) => {
      const at = laidOut(SAME_DEVICE_FILES, { extraMounts: [line] });
      await PASSES[pass](at);
      expect(existsSync(at.temp)).toBe(false);
    });

    it("keeps an in-folder bind mount alongside namespace and Docker Desktop mounts", async () => {
      const at = laidOut(SAME_DISK, { extraMounts: [NAMESPACE_MOUNT, DOCKER_DESKTOP_MOUNT] });
      const result = await PASSES[pass](at);
      expect(readFileSync(join(at.temp, "volume/precious.txt"), "utf8")).toBe(PAYLOAD);
      if (pass === "close") {
        expect(result).toMatchObject({ status: "pending", reason: "a volume is still mounted" });
      }
    });

    it.each([
      ["a volume from another disk", OTHER_DISK, "volume/precious.txt"],
      ["a folder mounted from the same disk", SAME_DISK, "volume/precious.txt"],
      ["a single mounted file", SINGLE_FILE, "mounted.txt"],
      ["a mount on the temporary folder itself", MOUNT_AT_ROOT, "precious.txt"],
    ])("keeps %s", async (_what, reading, file) => {
      const at = laidOut(reading);
      await PASSES[pass](at);
      expect(readFileSync(join(at.temp, file), "utf8")).toBe(PAYLOAD);
    });

    it("keeps a mount when its temporary folder path contains spaces", async () => {
      const at = laidOut(SPACED, { parent: "task data" });
      await PASSES[pass](at);
      expect(readFileSync(join(at.temp, "my volume/precious.txt"), "utf8")).toBe(PAYLOAD);
    });

    it("keeps a mount reached through a linked parent", async () => {
      const at = laidOut(SAME_DISK, { link: true });
      await PASSES[pass](at);
      expect(readFileSync(join(at.temp, "volume/precious.txt"), "utf8")).toBe(PAYLOAD);
    });

    it("removes the folder next to a look-alike mount path", async () => {
      const at = laidOut(NEIGHBOUR);
      await PASSES[pass](at);
      expect(existsSync(at.temp)).toBe(false);
    });

    it.each([
      ["unreadable", undefined],
      ["empty", ""],
      ["truncated", `${BASE_LINES.join("\n")}\n748 731 0:47 / /dev/shm/volume\n`],
    ])("keeps the folder when the mount list is %s", async (_state, list) => {
      const at = laidOut(SAME_DEVICE_FILES);
      machine.list = list;
      const result = await PASSES[pass](at);
      expect(existsSync(at.temp)).toBe(true);
      if (pass === "close") expect(result).toMatchObject({ status: "pending", reason: UNVERIFIED });
    });

    it.each(["darwin", "win32"] as const)(
      "still goes by device numbers on %s",
      async (platform) => {
        machine.platform = platform;
        const other = laidOut(OTHER_DISK);
        machine.list = undefined;
        await PASSES[pass](other);
        expect(existsSync(other.temp)).toBe(true);
        const plain = laidOut(SAME_DEVICE_FILES);
        machine.list = undefined;
        await PASSES[pass](plain);
        expect(existsSync(plain.temp)).toBe(false);
      },
    );
  },
);
