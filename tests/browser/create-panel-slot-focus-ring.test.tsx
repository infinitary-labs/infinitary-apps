import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The left rail scrolls, so it clips its panels at its own top edge, where
 * the create-your-own-panel slot stands flush; a focus ring drawn outside
 * the slot lost its top there. What an edge would cut draws its ring inside
 * its own edge (docs/keyboard.md, "Seeing where focus is").
 *
 * Data: a fresh home whose third crewmate finished its task, so the slot
 * shows (src/shared/createPanelSlot.ts), in the window's opening size.
 * Completion: the ask's ring, read with keyboard focus on it.
 * Platform prerequisites: none.
 * Shared resources: none beyond the page this file draws its one window in.
 */

/**
 * How far the box-shadow `shadow` draws above its element's top edge: an
 * inset layer draws none, and an outer one its spread and blur less its
 * downward offset. Chromium gives each layer as its colour, then the x, y,
 * blur and spread lengths, then `inset` for an inner one.
 */
function reachAbove(shadow: string): number {
  if (shadow === "none") return 0;
  const layers = shadow.split(/,(?![^(]*\))/);
  return Math.max(
    0,
    ...layers.map((layer) => {
      if (/\binset\b/.test(layer)) return 0;
      const [, y = 0, blur = 0, spread = 0] = [
        ...layer.replace(/rgba?\([^)]*\)/, "").matchAll(/-?[\d.]+(?=px)/g),
      ].map(([length]) => Number.parseFloat(length));
      return spread + blur - y;
    }),
  );
}

test("the create-your-own-panel slot draws its whole focus ring inside the left rail's top edge", async () => {
  await openSize();
  const home = subscribed(freshHome());
  const firstRun = home["inf:app:first-run"];
  if (!firstRun || typeof firstRun === "function") throw new Error("The home answers no first run");
  await openWindow(
    fakeBridge({ ...home, "inf:app:first-run": { ...firstRun, thirdCrewmateDoneAt: Date.now() } }),
  );
  const rail = () => document.querySelector<HTMLElement>('[data-rail="left"]');
  const ask = () =>
    document.querySelector<HTMLElement>('[data-rail="left"] [data-create-panel-slot-ask]');
  await expect.poll(ask).not.toBeNull();

  // From Hide, Shift+Tab reaches the ask by keyboard, so it shows focus.
  const hide = page
    .elementLocator(document.querySelector("[data-create-panel-slot]") as HTMLElement)
    .getByRole("button", { name: m.panelHide(), exact: true });
  (hide.element() as HTMLElement).focus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  const focused = ask() as HTMLElement;
  expect(document.activeElement, "the ask holds focus").toBe(focused);
  expect(focused.matches(":focus-visible"), "the ask shows its focus").toBe(true);

  // The rail clips at its padding box's top, its border's inner edge.
  const railBox = rail() as HTMLElement;
  const clipTop = railBox.getBoundingClientRect().top + railBox.clientTop;
  const room = focused.getBoundingClientRect().top - clipTop;
  const shadow = getComputedStyle(focused).boxShadow;
  expect(shadow, "the ask draws a ring").not.toBe("none");
  expect(reachAbove(shadow), "the ring's reach above the ask, within the rail").toBeLessThanOrEqual(
    room,
  );
});
