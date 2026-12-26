import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import {
  canvas,
  frames,
  layer,
  pageHidden,
  perchesOnChrome,
  ready,
  wait,
  waitFor,
} from "./sparrow";
import { openSize, openWindow } from "./window";

/**
 * The sparrow's pause while the window cannot be seen (docs/sparrow.md): a
 * hidden page stops every frame and gives back its pixels; nobody present
 * stops the loop but keeps the picture; showing it resumes. The brief:
 * "pauses when the window is hidden".
 */

test("hiding the window pauses the sparrow and showing it resumes", async () => {
  await commands.emulateReducedMotion("no-preference");
  await openSize();
  const bridge = fakeBridge(subscribed(freshHome()));
  await openWindow(bridge);
  await ready();
  await waitFor(() => frames() > 3, "frames while the window is shown");
  pageHidden(true);
  await wait(250);
  const hiddenFrames = frames();
  await wait(350);
  expect(frames(), "no frame work while the page is hidden").toBe(hiddenFrames);
  expect(canvas()?.width, "the hidden canvas gives back its pixels").toBe(0);
  expect(canvas()?.height).toBe(0);

  pageHidden(false);
  await expect
    .poll(() => (canvas()?.width ?? 0) > 0, {
      message: "the canvas draws again once the page shows",
      timeout: 5_000,
    })
    .toBe(true);
  await expect
    .poll(() => frames(), { message: "frames resume after the page shows" })
    .toBeGreaterThan(hiddenFrames);
  await waitFor(() => perchesOnChrome() || layer()?.sparrowPose?.state === "flying", "a live pose");

  // Section: nobody present at the computer also stops the loop, keeping the picture.
  bridge.push("inf:window:presence", { away: true, watched: true });
  await wait(250);
  const awayFrames = frames();
  await wait(350);
  expect(frames(), "no frame work while nobody is present").toBe(awayFrames);
  expect(canvas()?.width ?? 0, "the still picture stays while nobody is present").toBeGreaterThan(
    0,
  );
  bridge.push("inf:window:presence", { away: false, watched: true });
  await expect
    .poll(() => frames(), { message: "frames resume once someone is present" })
    .toBeGreaterThan(awayFrames);
}, 45_000);
