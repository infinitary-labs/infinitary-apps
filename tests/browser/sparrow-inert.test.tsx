import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { layer, ready } from "./sparrow";
import { openSize, openWindow } from "./window";

/**
 * The sparrow in an inert window (docs/sparrow.md): the layer lives inside
 * the window's inert root, so it stays inert with the window and never takes
 * keyboard focus. The brief: "stays inert when the window is inert".
 */

test("an inert window keeps the sparrow inert with it", async () => {
  await commands.emulateReducedMotion("no-preference");
  await openSize();
  const bridge = fakeBridge(subscribed(freshHome()));
  await openWindow(bridge);
  await ready();
  expect(
    layer()?.closest("[inert]") ?? null,
    "the live window leaves the sparrow out of inert",
  ).toBeNull();
  bridge.push("inf:devices:this-mac", {
    role: "home",
    left: null,
    command: { state: "stopped", ending: "quit" },
  });
  await expect
    .poll(() => layer()?.closest("[inert]") !== null, {
      message: "the stopped window marks its root inert",
      timeout: 5_000,
    })
    .toBe(true);
  expect(
    layer()?.querySelectorAll("button, a[href], input, select, textarea, [tabindex]") ?? [],
    "an inert sparrow layer holds no focusable control",
  ).toHaveLength(0);
  const root = layer();
  if (!root) return;
  expect(getComputedStyle(root).pointerEvents).toBe("none");
  await userEvent.keyboard("{Tab}");
  expect(
    document.activeElement?.closest("[data-sparrow-layer]") ?? null,
    "keyboard focus never lands in the sparrow layer",
  ).toBeNull();
}, 45_000);
