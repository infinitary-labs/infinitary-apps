import { homedir } from "node:os";
import { join } from "node:path";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";
import { HeldShells, type HolderHost } from "@core/terminals/holder/heldShells";
import { HOLDER_LEAVE_MS, holdTerminals } from "@core/terminals/holder/holder";
import { WINDOW_HOLDERS } from "@core/terminals/holder/holderLine";
import { type HolderStart, holderHost } from "@core/terminals/holder/startHolder";
import { keepTerminals, terminalsKept } from "@core/terminals/leaving";
import { loadTerminalParts } from "@core/terminals/terminals";
import { findOnPath } from "@core/userBin";
import { settingFrom } from "@shared/envSettings";
import { app } from "electron";
import { envForReplacedAppImage } from "./appImageRestart";
import type { UpdateRestart } from "./host/macUpdates";
import type { Shell } from "./shell";
import { onStopSignals } from "./stopSignals";
import { type WorkContext, workContext } from "./workContext";

/**
 * How this computer's terminals get a program of their own to run in
 * (docs/terminals.md, "The holder"): this app again, with no window.
 * `dataDir` is the folder the terminals belong to.
 */
export function terminalHolderHost(
  dataDir: string,
  { personLauncher, place, serviceManager }: WorkContext = workContext(),
): HolderHost {
  const outside = (): HolderStart["outside"] => {
    // A run from source starts a plain child: nothing is set up with the system for it.
    if (!app.isPackaged || !serviceManager) return undefined;
    if ("launchctl" in serviceManager)
      return {
        system: "mac",
        launchctl: serviceManager.launchctl,
        uid: process.getuid?.() ?? 0,
      };
    if ("schtasks" in serviceManager)
      return serviceManager.copies
        ? { system: "windows", copies: serviceManager.copies, dataDir }
        : undefined;
    const systemdRun = findOnPath("systemd-run", hostEnv());
    return systemdRun ? { system: "linux", systemdRun } : undefined;
  };
  const found = outside();
  return holderHost({
    build: app.getVersion(),
    flavor: place.flavor,
    launcher: personLauncher,
    // An AppImage's holder mounts the file again, and keeps nothing of this run's mount.
    env: () => envForReplacedAppImage(hostEnv(), process.env.APPDIR),
    ...(found ? { outside: found } : {}),
  });
}

/** The shells a window opens beside the first mate it controls. */
export const windowShells = (dataDir: string, work: WorkContext): HeldShells =>
  new HeldShells(join(dataDir, WINDOW_HOLDERS), terminalHolderHost(dataDir, work));

/**
 * What this computer's terminals run in, and the shell's ends for an update,
 * which leave them running; an update let go puts back what a quit does to them.
 */
export function terminalsThroughUpdate(
  shell: () => Pick<Shell, "quitForUpdate" | "updateNotReplaced">,
  dataDir: string,
  work: WorkContext,
): { terminals: HolderHost; updateRestart: UpdateRestart } {
  let before = terminalsKept();
  return {
    terminals: terminalHolderHost(dataDir, work),
    updateRestart: {
      prepare: async (stillWanted) => {
        before = terminalsKept();
        keepTerminals(true);
        let ended = false;
        try {
          ended = await shell().quitForUpdate(stillWanted);
        } finally {
          if (!ended) keepTerminals(before);
        }
        return ended;
      },
      notReplaced: () => {
        keepTerminals(before);
        return shell().updateNotReplaced();
      },
    },
  };
}

/** This app as the holder itself, until its last terminal is over. */
export async function runTerminalHolder([folder, id]: readonly string[]): Promise<number> {
  if (!folder || !/^[0-9a-f]{8}$/.test(id ?? "")) return 2;
  if (hostPlatform() === "darwin") app.setActivationPolicy("prohibited");
  // Never the folder of a program an update replaces.
  process.chdir(homedir());
  const stop = new AbortController();
  onStopSignals(() => stop.abort());
  // A development run may shorten the wait for its service, so a test leaves nothing running.
  const wait = app.isPackaged ? undefined : Number(settingFrom(process.env, "TERMINALS_LEAVE_MS"));
  await loadTerminalParts();
  await holdTerminals({
    folder,
    id: id as string,
    build: app.getVersion(),
    signal: stop.signal,
    leaveMs: wait || HOLDER_LEAVE_MS,
  });
  return 0;
}
