import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { posix } from "node:path";
import { promisify } from "node:util";

/**
 * On a Mac, the app the engine's Chrome runs from: a clone of the installed
 * one, its bytes and signature unchanged, in a folder named differently. macOS
 * opens an app by name or bundle id in the running copy that started first,
 * unless that copy runs from a folder of another name; then the installed app
 * gets it, running or not (docs/task-browser.md, "The person's own browser on
 * a Mac").
 */

/**
 * Any name but the installed app's. It must end in `.app`: Chrome finds its
 * own app by that, and without it refuses every process it starts for a page.
 */
// i18n-exempt: a folder name under the app's data, never words the app shows
const COPY_FOLDER = "Task Browser Chrome.app";

/**
 * How long a new copy's first run may take. macOS checks an app's files the
 * first time they run from a new place, about half a minute for Chrome's and
 * longer on a busy computer, well past the engine's start limit.
 */
const CHECK_MS = 180_000;

const run = promisify(execFile);

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * APFS clones each file, which takes no more disk until Chrome's update
 * replaces the installed one; elsewhere `cp` copies.
 */
async function cloneFolder(from: string, to: string, env: NodeJS.ProcessEnv): Promise<void> {
  await run("/bin/cp", ["-cRp", from, to], { env });
}

/** Runs the program once to print its version: macOS's check, with no window and no profile. */
async function checkByRunning(executable: string, env: NodeJS.ProcessEnv): Promise<void> {
  await run(executable, ["--version"], { env, timeout: CHECK_MS });
}

/**
 * Starts the installed app and lets it quit: headless, so no window or Dock
 * icon, and on a profile and keychain of its own, so nothing of the person's
 * is read. `--version` would not do, since it quits before macOS counts a run.
 */
async function runHeadless(
  executable: string,
  profile: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await run(
    executable,
    [
      "--headless",
      `--user-data-dir=${profile}`,
      "--use-mock-keychain",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-updater-scheduler",
      "--dump-dom",
      "about:blank",
    ],
    { env, timeout: CHECK_MS },
  );
}

/** A clone takes no disk here, but a backup would keep the whole app again. */
async function excludeFromBackups(folder: string, env: NodeJS.ProcessEnv): Promise<void> {
  await run("/usr/bin/tmutil", ["addexclusion", folder], { env });
}

export type EngineCopyOptions = {
  /** The app's own folder for the copies. */
  folder: string;
  env: () => NodeJS.ProcessEnv;
  log: (line: string) => void;
  clone?: (from: string, to: string, env: NodeJS.ProcessEnv) => Promise<void>;
  check?: (executable: string, env: NodeJS.ProcessEnv) => Promise<void>;
  runInstalled?: (executable: string, profile: string, env: NodeJS.ProcessEnv) => Promise<void>;
  exclude?: (folder: string, env: NodeJS.ProcessEnv) => Promise<void>;
};

export type EngineCopy = {
  /**
   * The executable to start the engine from, given the installed one: the
   * same program in the copy of its app once that is ready, and until then
   * the installed one, while the copy is made. A browser never waits for it.
   */
  executableFor: (installed: string) => Promise<string>;
  /** Settles once no copy is being made. */
  settled: () => Promise<void>;
};

/**
 * A browser updated while the app runs gets a copy of its own, since the one
 * already running still reads its files; the copies of other versions go when
 * the app next starts. A copy that cannot be made leaves the installed
 * executable, so the browser still opens.
 */
export function createEngineCopy(options: EngineCopyOptions): EngineCopy {
  const clone = options.clone ?? cloneFolder;
  const check = options.check ?? checkByRunning;
  const exclude = options.exclude ?? excludeFromBackups;
  const runInstalled = options.runInstalled ?? runHeadless;
  const ready = new Set<string>();
  const making = new Map<string, Promise<void>>();
  let prepared: Promise<void> | undefined;

  const fellBack = (error: unknown): void =>
    // i18n-exempt: a line in the app's log, which no window shows
    options.log(`[task-browser] the browser runs from where it is installed: ${String(error)}`);

  /** Every folder but this version's: no Chrome of this run has started from any yet. */
  const tidy = async (version: string): Promise<void> => {
    const names = await readdir(options.folder).catch(() => []);
    await Promise.all(
      names
        .filter((name) => name !== version)
        .map((name) =>
          rm(posix.join(options.folder, name), {
            recursive: true,
            force: true,
          }),
        ),
    );
  };

  /** Once, and before the first clone, so no backup can take one. */
  const prepare = async (version: string): Promise<void> => {
    await mkdir(options.folder, { recursive: true });
    await exclude(options.folder, options.env()).catch((error: unknown) =>
      // i18n-exempt: a line in the app's log, which no window shows
      options.log(`[task-browser] a backup may keep the browser's copy: ${String(error)}`),
    );
    await tidy(version);
  };

  const make = async (bundle: string, version: string, program: string): Promise<void> => {
    prepared ??= prepare(version);
    await prepared;
    const copy = posix.join(options.folder, version, COPY_FOLDER);
    if (await exists(copy)) {
      // Checked before it was kept; macOS may check it again after a restart.
      await check(posix.join(copy, program), options.env());
      return;
    }
    const staging = posix.join(options.folder, version, "staging");
    const profile = posix.join(options.folder, version, "run-profile");
    await mkdir(posix.dirname(copy), { recursive: true });
    try {
      // What an app that quit while copying left.
      await rm(staging, { recursive: true, force: true });
      // macOS can give an open by bundle id or a link to the copy while the
      // installed app has not run since it was installed or updated. Run
      // first, so no browser starts from the copy before that.
      await runInstalled(posix.join(bundle, program), profile, options.env());
      await clone(bundle, staging, options.env());
      await check(posix.join(staging, program), options.env());
      // Renamed whole, so a copy cut short or unchecked is never taken for one.
      await rename(staging, copy);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      // Chrome's helpers can still be writing as it quits.
      await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    }
  };

  return {
    executableFor: async (installed) => {
      const bundle = posix.dirname(posix.dirname(posix.dirname(installed)));
      const program = posix.relative(bundle, installed);
      try {
        // Its version is in it, so an update reads as another app.
        const info = await readFile(posix.join(bundle, "Contents", "Info.plist"));
        const version = createHash("sha256").update(info).digest("hex").slice(0, 16);
        const executable = posix.join(options.folder, version, COPY_FOLDER, program);
        if (ready.has(version) && (await exists(executable))) return executable;
        if (!making.has(version)) {
          const made = make(bundle, version, program)
            .then(() => void ready.add(version), fellBack)
            .finally(() => making.delete(version));
          making.set(version, made);
        }
      } catch (error) {
        fellBack(error);
      }
      return installed;
    },
    settled: async () => {
      await Promise.all([...making.values()]);
    },
  };
}
