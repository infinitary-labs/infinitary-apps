import type { WaitingCounts } from "@core/host";
import { app, BrowserWindow, screen } from "electron";
import { notchOverlayBounds } from "./notchOverlayGeometry";
import { notchOverlayPage } from "./notchOverlayPage";

/**
 * The waiting counts drawn at a MacBook's notch: a transparent, frameless,
 * never-focused window over the menu bar that stays above full-screen
 * apps, so the counts show over a video with no Infinitary window in front.
 * It shows only while no window of the app has focus; pressing it opens the
 * window. It needs no macOS privacy permission. Answers false on a display
 * with no notch, where the caller falls back to the menu bar item.
 */
let overlay: BrowserWindow | null = null;
let counts: WaitingCounts = { decisions: 0, notes: 0 };
let opener: () => void = () => {};

function apply(): void {
  const win = overlay;
  if (!win || win.isDestroyed()) return;
  const frontmost = BrowserWindow.getAllWindows().some((w) => w !== win && w.isFocused());
  const waiting = counts.decisions + counts.notes > 0;
  void win.webContents.executeJavaScript(
    `window.setCounts&&window.setCounts(${frontmost ? 0 : counts.decisions},${frontmost ? 0 : counts.notes})`,
  );
  if (waiting && !frontmost) win.showInactive();
  // Left up while the wings slide back, then hidden so it never covers menu bar items.
  else setTimeout(() => !win.isDestroyed() && win.hide(), 400);
}

export function showNotchOverlay(next: WaitingCounts, open: () => void): boolean {
  const bounds = notchOverlayBounds(screen.getPrimaryDisplay());
  if (!bounds) return false;
  counts = next;
  opener = open;
  if (!overlay || overlay.isDestroyed()) {
    overlay = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      focusable: false,
      // macOS otherwise keeps a window below the menu bar, where the notch is not.
      enableLargerThanScreen: true,
      resizable: false,
      skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlay.webContents.on("page-title-updated", (_event, title) => {
      if (title.startsWith("open:")) opener();
    });
    void overlay
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(notchOverlayPage())}`)
      .then(apply);
    app.on("browser-window-focus", apply);
    app.on("browser-window-blur", apply);
  } else {
    overlay.setBounds(bounds);
    apply();
  }
  return true;
}
