import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";

/**
 * The apps on this Mac and the programs running them, read by Infinitary
 * itself: which app a window belongs to is never the tool's word alone.
 */
export type MacApp = { bundleId: string; name: string; path: string; pids: number[] };
export type MacProgram = { pid: number; parent: number; path: string };

const exec = promisify(execFile);
const READ_MS = 5_000;

const FOLDERS = [
  "/Applications",
  "/Applications/Utilities",
  "/System/Applications",
  "/System/Applications/Utilities",
  "/System/Cryptexes/App/System/Applications",
  // i18n-exempt: a folder's name
  join(homedir(), "Applications"),
];
/** An app a person uses that sits in no folder of apps. */
const ELSEWHERE = ["/System/Library/CoreServices/Finder.app"];

/** Every running program with its parent and full path; throws when the system does not say. */
export async function readPrograms(): Promise<MacProgram[]> {
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid=,comm="], {
    env: hostEnv({ LC_ALL: "C" }),
    timeout: READ_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return programsFrom(stdout);
}

export function programsFrom(text: string): MacProgram[] {
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), path: match[3] ?? "" }] : [];
  });
}

/** The app whose own program this is; a helper inside an app is not the app. */
export function appOfProgram(path: string): string | undefined {
  const at = path.indexOf(".app/Contents/MacOS/");
  if (at < 0) return undefined;
  const app = path.slice(0, at + ".app".length);
  // Apps macOS keeps in a sealed image run under the image's own path.
  return app.replace("/System/Volumes/Preboot/Cryptexes/App/", "/System/Cryptexes/App/");
}

const identities = new Map<string, { changed: number; id?: { bundleId: string; name: string } }>();

async function identityOf(app: string): Promise<{ bundleId: string; name: string } | undefined> {
  const file = join(app, "Contents", "Info.plist");
  const changed = await stat(file).then(
    (found) => found.mtimeMs,
    () => undefined,
  );
  if (changed === undefined) return undefined;
  const kept = identities.get(app);
  if (kept?.changed === changed) return kept.id;
  const id = await exec(
    "/usr/bin/plutil",
    ["-extract", "CFBundleIdentifier", "raw", "-o", "-", file],
    {
      env: hostEnv({ LC_ALL: "C" }),
      timeout: READ_MS,
    },
  ).then(
    ({ stdout }) => {
      const bundleId = stdout.trim();
      return bundleId ? { bundleId, name: basename(app, ".app") } : undefined;
    },
    () => undefined,
  );
  identities.set(app, { changed, ...(id ? { id } : {}) });
  return id;
}

/** Every app in the folders of apps, and every other one that runs, with the programs running each. */
export async function readMacApps(): Promise<MacApp[]> {
  const [programs, ...listed] = await Promise.all([
    readPrograms(),
    ...FOLDERS.map((folder) =>
      readdir(folder).then(
        (names) => names.filter((name) => name.endsWith(".app")).map((name) => join(folder, name)),
        () => [] as string[],
      ),
    ),
  ]);
  const running = new Map<string, number[]>();
  for (const { pid, path } of programs) {
    const app = appOfProgram(path);
    if (app) running.set(app, [...(running.get(app) ?? []), pid]);
  }
  const paths = [...new Set([...listed.flat(), ...ELSEWHERE, ...running.keys()])];
  const apps = await Promise.all(
    paths.map(async (path): Promise<MacApp | undefined> => {
      const id = await identityOf(path);
      return id && { ...id, path, pids: running.get(path) ?? [] };
    }),
  );
  return apps.filter((app) => app !== undefined);
}
