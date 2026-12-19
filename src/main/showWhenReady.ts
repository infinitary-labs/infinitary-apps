/** A new main window as far as when it shows reads it (`showWhenReady`). */
export type ReadyWindow = {
  once(event: "ready-to-show", listener: () => void): unknown;
  webContents: { once(event: "did-finish-load", listener: () => void): unknown };
  isVisible(): boolean;
  maximize(): void;
  show(): void;
};

/**
 * Shows a new main window, made hidden, once its page first painted
 * (`ready-to-show`), so it never opens blank. Where Chromium draws on
 * Wayland (`--ozone-platform=wayland`), the compositor sends no frame to a
 * window not yet shown, so its page never paints and `ready-to-show` never
 * comes (#1168): there the window shows once its page finished loading
 * instead. Either shows it once: a second `show` would take the focus back
 * from wherever the person moved it meanwhile. A window saved maximized
 * (./windowPlace.ts) is maximized just before it shows, so it never shows
 * first at its smaller size.
 */
export function showWhenReady(win: ReadyWindow, chromiumPlatform: string, maximized = false): void {
  const show = () => {
    if (win.isVisible()) return;
    if (maximized) win.maximize();
    win.show();
  };
  win.once("ready-to-show", show);
  if (chromiumPlatform === "wayland") win.webContents.once("did-finish-load", show);
}
