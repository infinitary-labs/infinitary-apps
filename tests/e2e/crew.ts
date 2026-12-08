import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";

// What a journey reads of the first mate on the home stage. The stage draws
// one settled picture and no crew (docs/crew-orbits.md, "The window draws no
// crew"), so nothing here reads crew glyphs, their labels or a painted ring.

export async function waitForFirstmateIdle(page: Page, timeout = 30_000): Promise<void> {
  // A canvas that has drawn nothing is not an idle one: wait for the picture
  // and its state word together.
  await expect
    .poll(
      () =>
        page
          .getByRole("img", { name: /^First mate - /, includeHidden: true })
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const canvas = node as HTMLCanvasElement;
              const blank = document.createElement("canvas");
              blank.width = canvas.width;
              blank.height = canvas.height;
              return canvas.toDataURL() === blank.toDataURL()
                ? "undrawn"
                : canvas.getAttribute("aria-label");
            }),
          ),
      { timeout, intervals: [100] },
    )
    .toEqual(["First mate - idle"]);
}

/** After the paint that follows the last input. */
export function nextFrame(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}
