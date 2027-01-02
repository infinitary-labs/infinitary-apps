import type { Card } from "@shared/cards";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { seededHome, subscribed } from "./freshHome";
import { box, boxLocator, openOverlayOn, TITLES } from "./overlayMessage";
import { stageAtRest } from "./stack";

/**
 * Issue #1801: "while the person types anywhere in Infinitary, including the
 * main message box, no new card comes to the front until they send or stop
 * typing". The card overlay's message box holds cards the same way
 * (docs/typing-hold.md, "What it holds").
 * With no card the overlay opens as its message box alone; a card arriving
 * while the person types there waits off the stage until the box is emptied.
 */

beforeEach(() => {
  // A headless page's own focus follows the test runner's window, so the
  // window's focus is the test's to say.
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
});

afterEach(() => {
  Reflect.deleteProperty(document, "hasFocus");
});

test("a card arriving while the person types in the overlay's message box waits until the box is emptied", async () => {
  const home = subscribed(await seededHome({ titles: TITLES.slice(0, 1) }));
  const [card] = home["inf:cards:list"] as Card[];
  if (!card) throw new Error("The seeded home read no card");
  const bridge = await openOverlayOn({ ...home, "inf:cards:list": [] }, null);
  await expect.poll(() => document.querySelector("[data-overlay-message-alone]")).not.toBeNull();
  await expect.poll(() => document.activeElement).toBe(box());

  // Section: the card arrives between words typed in the box, and stays off the stage.
  await userEvent.keyboard("Tell the crew about the");
  bridge.answer("inf:cards:list", [card]);
  bridge.push("inf:cards", [card]);
  await userEvent.keyboard(" backups");
  await stageAtRest();
  expect(document.querySelector('[data-stage-entry="shown"]')).toBeNull();
  expect(document.querySelector("[data-overlay-message-alone]")).not.toBeNull();
  expect(box()?.value).toBe("Tell the crew about the backups");

  // Section: emptying the box ends the typing, and the card comes up.
  await userEvent.clear(boxLocator());
  await expect.element(page.getByRole("region", { name: TITLES[0], exact: true })).toBeVisible();
  expect(bridge.requests("inf:overlay:hide")).toEqual([]);
});
