/** Keep the worker source independent of helpers injected by the main bundle's minifier. */
export const DISK_NAME_FOR_MOUNT = String.raw`(platform, systemDrive, mount) => {
  const startup = { kind: "startup" };
  if (platform === "win32") {
    return systemDrive && mount.toUpperCase() === systemDrive.toUpperCase() + "\\"
      ? startup
      : undefined;
  }
  if (mount === "/") return startup;
  // The Mac's writable data volume can stop the walk at a system firmlink.
  if (platform === "darwin" && ["/Users", "/private", "/System/Volumes/Data"].includes(mount))
    return startup;
  const name =
    platform === "darwin"
      ? /^\/Volumes\/([^/]+)$/.exec(mount)?.[1]
      : platform === "linux"
        ? /^\/(?:run\/)?media\/[^/]+\/([^/]+)$/.exec(mount)?.[1]
        : undefined;
  return name ? { kind: "named", name } : undefined;
}`;

/**
 * Reads `/proc/self/mountinfo` for the mount holding a path, its deepest mount point and the
 * last one listed there. Btrfs gives each subvolume its own `stat` device number. Only this
 * list's `major:minor` tells that a `/home` subvolume is the startup disk's file system.
 */
export const DISK_FILE_SYSTEM_FOR_PATH = String.raw`(mountinfo, path) => {
  let held, startup;
  for (const line of mountinfo.split("\n")) {
    const [, , device, , escaped] = line.split(" ");
    if (!escaped) continue;
    // The kernel writes a space, tab, newline or backslash in a mount point as octal.
    const point = escaped.replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(parseInt(code, 8)));
    if (point === "/") startup = device;
    const holds = point === "/" || path === point || path.startsWith(point + "/");
    if (holds && (!held || point.length >= held.point.length)) held = { device, point };
  }
  return held && startup ? { fileSystem: held.device, startup: held.device === startup } : undefined;
}`;

/**
 * A thread's function that reads the volume holding one path: its reading,
 * null for a path that is not there, or undefined where it cannot tell.
 */
const READ_ONE = `
  const { readFileSync, realpathSync, statSync, statfsSync } = require("node:fs");
  const { dirname } = require("node:path");
  const { createHash } = require("node:crypto");
  const diskName = ${DISK_NAME_FOR_MOUNT};
  const diskFileSystem = ${DISK_FILE_SYSTEM_FOR_PATH};
  const label = (path, mountPath) => {
    const named = diskName(process.platform, process.env.SystemDrive ?? process.env.SYSTEMDRIVE, mountPath);
    if (process.platform !== "linux" || named?.kind === "startup") return { diskName: named };
    let held;
    // An unreadable list leaves the disk as its mount names it, never the reading unanswered.
    try { held = diskFileSystem(readFileSync("/proc/self/mountinfo", "utf8"), path); } catch {}
    return held?.startup ? { diskName: { kind: "startup" } } : { diskName: named, fileSystem: held?.fileSystem };
  };
  const read = (path) => { try {
    const meta = statSync(path, { bigint: true });
    const fs = statfsSync(path, { bigint: true });
    const root = (entry) => [entry.dev, entry.ino, entry.birthtimeNs].join(":");
    const resolved = realpathSync(path);
    let mountPath = resolved;
    let mount = meta;
    for (let parent = dirname(mountPath); parent !== mountPath; parent = dirname(mountPath)) {
      const entry = statSync(parent, { bigint: true });
      if (entry.dev !== meta.dev) break;
      mountPath = parent;
      mount = entry;
    }
    const current = statSync(path, { bigint: true });
    const currentMount = statSync(mountPath, { bigint: true });
    const freeBytes = Number(fs.bavail * fs.bsize);
    const totalBytes = Number(fs.blocks * fs.bsize);
    const stable = root(meta) === root(current) && root(mount) === root(currentMount);
    return stable && Number.isSafeInteger(freeBytes) && Number.isSafeInteger(totalBytes) &&
      freeBytes >= 0 && totalBytes > 0 && freeBytes <= totalBytes ? {
        device: meta.dev, freeBytes, totalBytes, ...label(resolved, mountPath),
        mountIdentity: createHash("sha256").update(JSON.stringify([mountPath, root(mount), fs.type.toString()])).digest("hex"),
        volumeIdentity: createHash("sha256").update(root(current)).digest("hex"),
      } : undefined;
  } catch (error) {
    return error.code === "ENOENT" ? null : undefined;
  } };
`;

/** A thread that reads the path or list of paths it is started with, then ends. */
export const READ_VOLUME = `${READ_ONE}
  const { parentPort, workerData } = require("node:worker_threads");
  // A list answers path by path, so a path that blocks leaves the answers before it delivered.
  if (Array.isArray(workerData)) for (const path of workerData) parentPort.postMessage([path, read(path)]);
  else parentPort.postMessage(read(workerData));
`;

/**
 * A thread kept between readings, answering in order: a path with its volume's reading, and a
 * list path by path, each answer naming its path.
 */
export const READ_VOLUMES = `${READ_ONE}
  const { parentPort } = require("node:worker_threads");
  parentPort.on("message", (asked) => {
    if (Array.isArray(asked)) for (const path of asked) parentPort.postMessage([path, read(path)]);
    else parentPort.postMessage(read(asked));
  });
`;
