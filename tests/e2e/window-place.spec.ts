import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { type Rect, within } from "./layout";
import { readInMain } from "./mainProcess";

/**
 * Issue #919: the main window opened at its default size and place at every
 * start, however the person had left it. It now reopens where it was left,
 * after a quit or a crash, and on a screen still connected when the one it
 * was left on is gone. An isolated run remembers only when asked
 * (INFINITARY_WINDOW_PLACE=remember), so every other journey opens at the
 * default.
 */

const REMEMBER = { INFINITARY_WINDOW_PLACE: "remember" };

const savedPlace = (launched: LaunchedApp) =>
  JSON.parse(readFileSync(join(launched.userDataDir, "window-place.json"), "utf8")) as Rect;

/** The main window's bounds, as the window manager left them, and the primary screen's work area. */
function windowAndScreen(launched: LaunchedApp): Promise<{ bounds: Rect; workArea: Rect }> {
  return readInMain(() =>
    launched.app.evaluate(({ BrowserWindow, screen }) => {
      const shown = BrowserWindow.getAllWindows()[0];
      if (!shown) throw new Error("App window missing");
      return { bounds: shown.getNormalBounds(), workArea: screen.getPrimaryDisplay().workArea };
    }),
  );
}

/**
 * Moves and resizes the window to `offset` inside the primary work area, and
 * waits until the place it was left at is saved. The window manager may
 * adjust what was asked; the window's own bounds are what is kept.
 */
async function moveWindow(launched: LaunchedApp, offset: Rect): Promise<Rect> {
  const { workArea } = await windowAndScreen(launched);
  const wanted = { ...offset, x: workArea.x + offset.x, y: workArea.y + offset.y };
  await readInMain(() =>
    launched.app.evaluate(
      ({ BrowserWindow }, next) => BrowserWindow.getAllWindows()[0]?.setBounds(next),
      wanted,
    ),
  );
  let left: Rect = wanted;
  const asText = (place: Rect) => [place.x, place.y, place.width, place.height].join(",");
  await expect
    .poll(
      async () => {
        left = (await windowAndScreen(launched)).bounds;
        try {
          return asText(savedPlace(launched)) === asText(left);
        } catch {
          return false;
        }
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return left;
}

/** Ends the app the way a crash or a power cut does: no quit, no window closing. */
async function crash(launched: LaunchedApp): Promise<void> {
  const child = launched.app.process();
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
  child.kill("SIGKILL");
  await exited;
}

test("the main window reopens where it was left, after a quit and after a crash", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("window-place-");
  let launched = await launchApp({ userDataDir, env: REMEMBER });
  try {
    const quitAt = await moveWindow(launched, { x: 40, y: 30, width: 1000, height: 700 });
    await test.step("after a quit it reopens at the size and place it was left", async () => {
      await launched.close();
      launched = await launchApp({ userDataDir, homeDir: launched.homeDir, env: REMEMBER });
      expect((await windowAndScreen(launched)).bounds).toEqual(quitAt);
    });

    await test.step("after a crash it reopens at the place saved before it", async () => {
      const crashAt = await moveWindow(launched, { x: 120, y: 90, width: 1100, height: 720 });
      await crash(launched);
      launched = await launchApp({ userDataDir, homeDir: launched.homeDir, env: REMEMBER });
      expect((await windowAndScreen(launched)).bounds).toEqual(crashAt);
    });
  } finally {
    await launched.close();
  }
});

test("a window left on a screen that is gone reopens whole on a connected one", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("window-place-gone-");
  let launched = await launchApp({ userDataDir, env: REMEMBER });
  try {
    const { workArea } = await windowAndScreen(launched);
    await launched.close();
    // A monitor far to the right of every connected screen, as when a monitor the window was left on is unplugged.
    const gone = {
      x: workArea.x + workArea.width + 5000,
      y: workArea.y + 200,
      width: 1000,
      height: 700,
      maximized: false,
    };
    // e2e-fixture: mutation -- leave a saved place on a screen this computer no longer has
    writeFileSync(join(userDataDir, "window-place.json"), JSON.stringify(gone));
    launched = await launchApp({ userDataDir, homeDir: launched.homeDir, env: REMEMBER });
    const { bounds } = await windowAndScreen(launched);
    // It fits on the screen as it was, so it keeps its size and only moves.
    expect([bounds.width, bounds.height]).toEqual([gone.width, gone.height]);
    expect(within(bounds, workArea)).toEqual([]);
  } finally {
    await launched.close();
  }
});

test("a window closed while the app keeps running reopens where it was left", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("window-place-reopen-");
  const launched = await launchApp({ userDataDir, env: REMEMBER });
  try {
    const closedAt = await moveWindow(launched, { x: 60, y: 50, width: 1050, height: 720 });
    const reopened = launched.app.waitForEvent("window");
    await readInMain(() =>
      launched.app.evaluate(({ app, BrowserWindow }) => {
        // A development run quits with its last window; a Mac's app, and one
        // that keeps working from the top bar's icon, stays running. Every
        // quit the close starts is held until the reopened window is read:
        // the core's disposal asks to quit again when it ends
        // (deferCoreDisposal), which may come after the window is back.
        const hold = (event: { preventDefault: () => void }) => event.preventDefault();
        (globalThis as { windowPlaceQuitHold?: typeof hold }).windowPlaceQuitHold = hold;
        app.on("before-quit", hold);
        BrowserWindow.getAllWindows()[0]?.close();
      }),
    );
    await expect
      .poll(() =>
        readInMain(() =>
          launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
        ),
      )
      .toBe(0);
    // The Dock's click; the top bar's icon opens its new window the same way (src/main/mainWindow.ts).
    await readInMain(() => launched.app.evaluate(({ app }) => void app.emit("activate")));
    await reopened;
    expect((await windowAndScreen(launched)).bounds).toEqual(closedAt);
  } finally {
    const child = launched.app.process();
    try {
      // An app that already ended holds no quit to drop, and asking it would
      // replace the test's own failure with a closed-app error.
      if (child.exitCode === null && child.signalCode === null)
        await readInMain(() =>
          launched.app.evaluate(({ app }) => {
            const held = globalThis as { windowPlaceQuitHold?: () => void };
            if (held.windowPlaceQuitHold) app.off("before-quit", held.windowPlaceQuitHold);
          }),
        );
    } finally {
      await launched.close();
    }
  }
});
