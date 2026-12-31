import { parseInvokeRequest } from "@shared/ipc";
import type { BrowserViewer } from "../browser/browserViews";
import type { CoreServices } from "../coreServices";
import type { OwnWindow } from "../ownWindow";
import { recordStartAtLogin } from "../storage/startAtLoginRecord";

/**
 * The window beside a first mate a command started says it is open
 * (docs/run.md, "The window opened beside it"). It is this computer's own, so
 * what it says about someone being there is about this computer.
 */
export function answerOwnWindowHere(
  services: Pick<CoreServices, "someoneHere" | "paths">,
  ownWindow: OwnWindow | undefined,
  startAtLogin: () => Promise<boolean>,
  rawArgs: unknown,
  viewer: BrowserViewer,
): unknown {
  parseInvokeRequest("inf:own-window:here", rawArgs);
  if (ownWindow) {
    ownWindow.here(viewer);
    services.someoneHere.thisComputer(viewer);
    // What the system starts at login, remembered in the folder as the
    // window reads it, each time it opens (storage/startAtLoginRecord.ts).
    void startAtLogin().then(
      (enabled) => recordStartAtLogin(services.paths.userData, enabled),
      () => {},
    );
  }
  return { ok: true };
}
