import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { canvas, layer, perchesOnChrome, pose, ready } from "./sparrow";
import { openSize, openWindow } from "./window";

/**
 * The in-window sparrow's layer and perch geometry (docs/sparrow.md): one
 * pointer-events-none layer above the rails, cards and top bar draws the 3D
 * sparrow over the real window and rests it on the window's chrome. The
 * captain: "I want it to look 3d realistic sparrow ... I also want it to fly
 * across the screen, sit on panels etc".
 */

test("the sparrow draws in a pointer-through, unfocusable layer and perches on the window's chrome", async () => {
  await commands.emulateReducedMotion("no-preference");
  await openSize();
  await openWindow(fakeBridge(subscribed(freshHome())));
  await ready();

  const root = layer();
  const drawing = canvas();
  expect(root, "the sparrow layer is in the window").not.toBeNull();
  expect(drawing, "the sparrow draws on a canvas").not.toBeNull();
  if (!root || !drawing) return;
  expect(getComputedStyle(root).pointerEvents, "layer lets pointer events through").toBe("none");
  expect(getComputedStyle(drawing).pointerEvents, "canvas lets pointer events through").toBe(
    "none",
  );
  expect(
    root.getAttribute("aria-hidden"),
    "the decorative sparrow is hidden from assistive tech",
  ).toBe("true");
  expect(
    root.querySelectorAll(
      'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]',
    ),
    "no focusable node lives in the sparrow layer",
  ).toHaveLength(0);
  expect(drawing.tabIndex, "the canvas never enters the tab order").toBeLessThan(0);
  const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
  expect(
    hit?.closest("[data-sparrow-layer]") ?? null,
    "the canvas never receives a pointer hit",
  ).toBeNull();
  expect(drawing.width, "the canvas has a drawn backing size").toBeGreaterThan(0);
  expect(drawing.height).toBeGreaterThan(0);

  await expect
    .poll(() => perchesOnChrome(), {
      message: "the sparrow's foot rests on a panel header, the message box or the top bar",
    })
    .toBe(true);
  const current = pose();
  expect(Number.isFinite(current.x) && Number.isFinite(current.y)).toBe(true);
  expect(current.x).toBeGreaterThan(0);
  expect(current.x).toBeLessThan(window.innerWidth);
  expect(current.y).toBeGreaterThan(0);
  expect(current.y).toBeLessThanOrEqual(window.innerHeight);
}, 45_000);
