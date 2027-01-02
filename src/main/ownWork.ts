import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { pauseInBackground, readInstalled, resumeInBackground } from "@core/helper/background";
import { folderHolder } from "@core/helper/lock";
import type { WorkContext } from "./workContext";

/**
 * This user's own work service: how the app starts, pauses and resumes the
 * work it runs in the background, apart from the first mate's own.
 */
export function ownWork(work: WorkContext, dataDir: string) {
  const { serviceManager } = work;
  const workBackground = serviceManager
    ? {
        flavor: work.place.flavor,
        dataDir: work.place.dataDir,
        spelling: work.place.folderSpelling,
        homeDir: homedir(),
        uid: process.getuid?.() ?? userInfo().uid,
        ...serviceManager,
      }
    : null;
  // This user's own work service, as an update pauses and resumes it
  // (`pauseInBackground`), for a first mate that joins its work at its
  // start (docs/devices.md, "Work a move left beside the first mate"). None
  // where its folder is not the first mate's own `work` folder, which is
  // where a move put it beside the first mate.
  const ownWorkService = () => {
    const background = workBackground;
    if (!background || work.place.dataDir !== join(dataDir, "work")) return null;
    return {
      pause: async () => {
        const { service } = readInstalled(background.dataDir);
        if (service) await pauseInBackground(background, service);
      },
      resume: async () => {
        const { service } = readInstalled(background.dataDir);
        if (service) await resumeInBackground(background, service);
      },
    };
  };
  // The work service alone finishes a move placed here or takes it back, and one with Start at
  // login off runs only once something starts it after this computer did.
  const keepWorkGoing = async () => {
    if (folderHolder(work.place.dataDir) !== null) return;
    await ownWorkService()
      ?.resume()
      .catch((error: unknown) =>
        console.warn(`[work] could not start the work service: ${String(error)}`),
      );
  };
  return { workBackground, ownWorkService, keepWorkGoing };
}
