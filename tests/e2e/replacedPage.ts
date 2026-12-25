import { expect, type Page } from "@playwright/test";
import { appOf, readInMain } from "./mainProcess";

/** Playwright's words for a read whose page was replaced before it answered. */
const PAGE_REPLACED = /Execution context was destroyed/;

/** Whether a read failed only because its page was replaced before it answered. */
export function pageReplaced(error: unknown): boolean {
  return error instanceof Error && PAGE_REPLACED.test(error.message);
}

/**
 * A read of a page the app may replace meanwhile, for `expect.poll`, which
 * stops at a read that throws: it answers `replaced` when the page went before
 * it answered, so the poll reads the next page, and throws any other failure.
 */
export async function unlessReplaced<T, R>(read: Promise<T>, replaced: R): Promise<T | R> {
  try {
    return await read;
  } catch (error) {
    if (pageReplaced(error)) return replaced;
    throw error;
  }
}

/** Whether the app is starting its window over: the page there now answers until the new one commits. */
function startingOver(page: Page): Promise<boolean> {
  const app = appOf(page);
  if (!app) throw new Error("No launched app owns this page");
  return readInMain(() =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.webContents.isLoadingMainFrame()),
    ),
  );
}

/**
 * Returns once a window beside a command is welcomed by it, on the page that
 * stays. The command takes seconds on a busy runner; past ten the window
 * draws under a notice and starts over at the welcome (docs/run.md, "The
 * window opened beside it"), and the page it leaves can still answer a read
 * the command took, so an answer counts only once no window is starting over.
 */
export async function untilWelcomed(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        (await unlessReplaced(
          page.evaluate(() =>
            window.infinitary.devices.list().then(
              () => true,
              () => false,
            ),
          ),
          false,
        )) && !(await startingOver(page)),
      { timeout: 60_000 },
    )
    .toBe(true);
}
