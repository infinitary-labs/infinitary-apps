import { WindowRuns } from "./windowRuns";
import { openMainWindows } from "./windows";

/**
 * Window commands asked from outside the window, answered by the shell page
 * of the focused main window, else the first (`./windowRuns.ts`).
 */
export const windowRuns = new WindowRuns({
  page: () => {
    const windows = openMainWindows();
    const win = windows.find((candidate) => candidate.isFocused()) ?? windows[0];
    return win && !win.webContents.isDestroyed() ? win.webContents : undefined;
  },
});
