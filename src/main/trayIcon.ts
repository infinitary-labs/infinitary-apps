/// <reference types="vite/client" />
/// <reference types="electron-vite/node" />

import { type WaitingCounts, waitingTitle } from "@core/waitingCounts";
import { onLanguageChange } from "@shared/i18n/current";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { app, Menu, nativeImage, Tray } from "electron";
import trayIconPath from "./assets/trayIcon.png?asset";

/**
 * Closing the window keeps Firstmate working on a desktop with no Dock
 * (design skill readme, "Linux desktop conventions"): the app's icon stays
 * in the desktop's top bar while Firstmate runs, and pressing it opens the
 * window again. Its menu holds Open Infinitary and Quit Infinitary, worded
 * in the app's language and again when it changes.
 * The mark is the app icon's, rendered by scripts/render-tray-icon.mjs.
 *
 * Build-time only, like ./frames/fontFiles.ts: `?asset` needs
 * electron-vite's plugin, so nothing unit-tested imports this module.
 */

let shown: Tray | null = null;

export function showTrayIcon(open: () => void): void {
  if (shown) return;
  const tray = new Tray(nativeImage.createFromPath(trayIconPath));
  tray.setToolTip("Infinitary");
  const worded = () =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: m.trayOpen(), click: open },
        { type: "separator" },
        { label: m.trayQuit(), click: () => app.quit() },
      ]),
    );
  worded();
  onLanguageChange(worded);
  tray.on("click", open);
  shown = tray;
}

/**
 * On a Mac the menu bar item beside the notch: its title is how many
 * decisions and notes wait on the captain, and it is there only while
 * something waits. Pressing it opens the window; its tooltip spells out both counts and any Attention cards.
 * It is a text-only item, so it has no image.
 */
let waitingItem: Tray | null = null;

export function showWaitingItem(counts: WaitingCounts, open: () => void): void {
  if (counts.decisions + counts.notes + counts.attention === 0) {
    waitingItem?.destroy();
    waitingItem = null;
    return;
  }
  if (!waitingItem) {
    waitingItem = new Tray(nativeImage.createEmpty());
    waitingItem.on("click", open);
  }
  waitingItem.setTitle(waitingTitle(counts));
  waitingItem.setToolTip(
    [
      m.trayDecisions({ count: formatNumber(counts.decisions) }),
      m.trayNotes({ count: formatNumber(counts.notes) }),
      ...(counts.attention
        ? [`${m.uiCardKindAttention()}: ${formatNumber(counts.attention)}`]
        : []),
    ].join("\n"),
  );
}
