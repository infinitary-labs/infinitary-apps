import type { Page } from "@playwright/test";

/**
 * Gives the window a clipboard of its own, so a journey that copies neither reads nor changes the clipboard of the
 * computer it runs on. The answer reads every text the window wrote, in order. A reload of the page drops it.
 */
export async function privateClipboard(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const written: string[] = [];
    (window as unknown as { __copied: string[] }).__copied = written;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
  });
  return () => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
}
