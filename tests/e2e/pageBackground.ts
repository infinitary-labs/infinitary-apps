import type { Page } from "@playwright/test";

export type FlashSample = { theme: string; bg: string; lum: number };

/**
 * Records every distinct body background while a panel is built or captured.
 * The e2e window stays hidden, so this is the page's own painted background
 * (the surface a shown window would flash), sampled from a mutation observer
 * plus a timer rather than an OS screen recording.
 */
export async function watchPageBackground(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = window as Window & { __fmFlash?: FlashSample[] };
    target.__fmFlash = [];
    const record = () => {
      const theme = document.body?.dataset.theme ?? "";
      const bg = getComputedStyle(document.body).backgroundColor;
      const nums = bg.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
      const lum =
        (0.2126 * (nums[0] ?? 0) + 0.7152 * (nums[1] ?? 0) + 0.0722 * (nums[2] ?? 0)) / 255;
      const samples = target.__fmFlash ?? [];
      const last = samples[samples.length - 1];
      if (!last || last.theme !== theme || Math.abs(last.lum - lum) > 0.02) {
        samples.push({ theme, bg, lum });
      }
    };
    record();
    new MutationObserver(record).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });
    new MutationObserver(record).observe(document.body, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });
    window.setInterval(record, 32);
  });
}

export async function pageBackgroundSamples(page: Page): Promise<FlashSample[]> {
  return page.evaluate(() => {
    const target = window as Window & { __fmFlash?: FlashSample[] };
    return target.__fmFlash ?? [];
  });
}
