import { expect, test } from "vitest";
import { commands, page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { canvas, foot, frames, layer, perchesOnChrome, pose, ready, wait } from "./sparrow";
import { openSize, openWindow } from "./window";

/**
 * The in-window sparrow under prefers-reduced-motion (docs/sparrow.md): it
 * paints one still frame on a perch and repaints only when the window's
 * chrome moves, such as after a resize. The brief: "paints one still frame
 * under prefers-reduced-motion".
 */

test("reduced motion paints one still frame that follows a resize without animating", async () => {
  await commands.emulateReducedMotion("reduce");
  await openSize();
  await openWindow(fakeBridge(subscribed(freshHome())));
  await ready();
  await expect
    .poll(() => layer()?.sparrowPose?.state, { message: "the still frame is perched" })
    .toBe("perched");
  await wait(250);
  const settledFrames = frames();
  await wait(350);
  expect(frames(), "the reduced-motion still frame never animates").toBe(settledFrames);
  expect(perchesOnChrome(), "the still frame rests on a real perch").toBe(true);
  const before = foot();
  if (!before) throw new Error("No foot position before resizing");
  expect(pose().state).toBe("perched");

  // Section: a smaller window resizes the canvas and repaints one still frame.
  await page.viewport(960, 640);
  await expect
    .poll(() => frames(), { message: "a resize repaints the still frame", timeout: 8_000 })
    .toBeGreaterThan(settledFrames);
  await expect
    .poll(() => canvas()?.clientWidth === 960 && canvas()?.clientHeight === 640, {
      message: "the canvas covers the resized window",
    })
    .toBe(true);
  expect(perchesOnChrome(), "the resized still frame keeps to a real perch").toBe(true);
  const afterSmall = pose();
  expect(afterSmall.x).toBeGreaterThan(0);
  expect(afterSmall.x).toBeLessThan(960);
  expect(afterSmall.y).toBeGreaterThan(0);
  expect(afterSmall.y).toBeLessThanOrEqual(640);
  const smallFrames = frames();
  await wait(300);
  expect(frames(), "the resized still frame settles again").toBe(smallFrames);

  // Section: a wider window moves the chrome the bird rests on; the next still follows it.
  await page.viewport(1600, 900);
  await expect
    .poll(() => frames(), { message: "the wider resize repaints the still frame", timeout: 8_000 })
    .toBeGreaterThan(smallFrames);
  await expect
    .poll(() => perchesOnChrome(), {
      message: "the wider still frame keeps to a moved perch",
      timeout: 5_000,
    })
    .toBe(true);
  const afterWide = foot();
  if (!afterWide) throw new Error("No foot position after resizing");
  expect(
    afterWide.x !== before.x || afterWide.y !== before.y || afterSmall.x !== before.x,
    "at least one resize moved the perch's feet",
  ).toBe(true);
  const wideFrames = frames();
  await wait(300);
  expect(frames(), "the wider still frame settles too").toBe(wideFrames);
}, 45_000);
