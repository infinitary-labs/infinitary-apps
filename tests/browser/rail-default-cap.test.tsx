import { expect, test } from "vitest";
import { page } from "vitest/browser";
import "../../src/renderer/src/design/tokens/spacing.css";
import "../../src/renderer/src/design/styles.css";

// Intent: the captain's rule, the cap on a rail's width applies to the
// default width too, so a rail nobody dragged narrows where the window is
// too small for its 300 px default: at 900 px the cap is (900 - 360) / 2.

async function drawnWidth(windowWidth: number, side: "left" | "right"): Promise<number> {
  await page.viewport(windowWidth, 700);
  const rail = document.createElement("div");
  rail.setAttribute("data-rail", side);
  const panel = document.createElement("div");
  panel.setAttribute("data-side-panel", "");
  rail.append(panel);
  document.body.append(rail);
  try {
    await expect.poll(() => window.innerWidth).toBe(windowWidth);
    return Math.round(rail.getBoundingClientRect().width);
  } finally {
    rail.remove();
  }
}

test("an undragged rail in a 900 px window is drawn at the cap, 270 px, on both sides", async () => {
  expect(await drawnWidth(900, "left")).toBe(270);
  expect(await drawnWidth(900, "right")).toBe(270);
});

test("an undragged rail keeps its 300 px default where the cap allows it", async () => {
  expect(await drawnWidth(1100, "left")).toBe(300);
});
