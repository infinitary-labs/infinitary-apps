import { mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { UpdateDownload, UpdateProgress } from "@shared/workUpdate";
import { hostEnv } from "../hostEnv";
import { releasesPageFor } from "../update/updateChannels";
import { downloadChecked, UpdateChecksumProblem } from "../update/updateDownload";
import { startWindowsHandOver, windowsHandOverScript } from "../update/windowsInstall";
import type { Installed } from "./background";

/**
 * A Windows PC that runs work, updated by its home (docs/helper.md, "A
 * Windows PC's update"; `windows-work-update`): the home's download order
 * names its version's Windows installer and that file's SHA-256. The run
 * downloads it into the work folder, keeps it only when its bytes match,
 * and answers that it restarts. Once the run let the folder go, it starts
 * the hand-over (`windowsHandOverScript` with `work`), which waits for this
 * run to end, runs the installer silently for this person and starts the
 * work entry in Task Scheduler again, and any window of the app that was
 * open, on the new version. Nothing here checks who published the
 * installer: until the Windows package is signed, the download site and
 * its checksum are what it trusts, as for the app's own update.
 */

/** The folder in the work folder the installer downloads into. */
export const WORK_INSTALLER_FOLDER = "update-installer";

export type WorkInstallerOptions = {
  dataDir: string;
  installed: Installed;
  download: UpdateDownload;
  /** The installed app's program, which the hand-over opens again for a window that was open. */
  executable: string;
  /** This run's process, which the hand-over waits for. */
  pid?: number;
  onProgress: (progress: UpdateProgress) => void;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Starts the hand-over; Windows' own unless a test stands in. */
  handOver?: (script: string) => Promise<void>;
  log?: (line: string) => void;
};

export type WorkInstallerAnswer = { received: number; total?: number } & (
  | { restarts: true; afterRun: () => Promise<void> }
  | { fallback: "failed" | "mismatch" }
);

/**
 * What a work run hands its installer over with. No data folder: the run's
 * own is the work folder, which no window opens on, and the windows it ends
 * and opens again are the app's on the person's own folder.
 */
export function workHandOverValues(values: {
  pid: number;
  installer: string;
  executable: string;
  task: string;
}): Parameters<typeof windowsHandOverScript>[0] {
  return {
    pid: values.pid,
    installer: values.installer,
    executable: values.executable,
    page: releasesPageFor("stable"),
    work: { task: values.task },
  };
}

/**
 * Downloads and checks the installer, and answers what follows once the
 * run let the folder go. A run with no Task Scheduler entry, whose end
 * nothing would start again, changes nothing and answers `fallback`, as
 * does a download that failed, stopped or did not match (`mismatch`).
 */
export async function downloadInstallerHere(
  options: WorkInstallerOptions,
): Promise<WorkInstallerAnswer> {
  const task = options.installed.service?.label;
  if (!task) return { fallback: "failed", received: 0 };
  const folder = join(options.dataDir, WORK_INSTALLER_FOLDER);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const file = join(folder, basename(new URL(options.download.url).pathname));
  let count: { received: number; total?: number } = { received: 0 };
  try {
    await downloadChecked(options.fetchImpl ?? globalThis.fetch, options.download, file, {
      signal: options.signal,
      onProgress: (received, total) => {
        count = { received, ...(total !== undefined && received <= total ? { total } : {}) };
        options.onProgress({ ...count, state: "downloading" });
      },
    });
  } catch (caught) {
    rmSync(folder, { recursive: true, force: true });
    // i18n-exempt: a line in that computer's own log, never shown
    options.log?.(`could not download the installer here: ${String(caught)}`);
    return { fallback: caught instanceof UpdateChecksumProblem ? "mismatch" : "failed", ...count };
  }
  options.onProgress({ ...count, state: "updating" });
  const script = windowsHandOverScript(
    workHandOverValues({
      pid: options.pid ?? process.pid,
      installer: file,
      executable: options.executable,
      task,
    }),
  );
  const handOver = options.handOver ?? ((text: string) => startWindowsHandOver(text, hostEnv()));
  return {
    restarts: true,
    ...count,
    afterRun: async () => {
      try {
        await handOver(script);
      } catch (error) {
        // Its task's start each minute starts this version again, with nothing changed.
        // i18n-exempt: a line in that computer's own log, never shown
        options.log?.(`could not hand the installer over: ${String(error)}`);
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}
