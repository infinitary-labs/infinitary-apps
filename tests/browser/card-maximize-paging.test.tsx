import type { Appearance } from "@shared/preferences";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  MAXIMIZE_LABEL,
  PUT_ASIDE_LABEL,
  RESTORE_LABEL,
} from "../../src/renderer/src/design/cards/cardSizeWords";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The pager keeps the shown card's size (issue #436: "keep the control and
 * keep the maximized size while moving between cards"), and a restored size
 * the same way. With Keep cards maximized off, the arrows, Show the previous card, Show the
 * next card and the new badge bring the next card maximized from a maximized
 * card and at its usual size from a restored one, even with Default card size
 * at Maximized; putting a card aside still follows Default card size.
 */

const TITLES: [string, string, string] = [
  "Compare the two launch plans",
  "Pick the release window",
  "Choose the beta testers",
];

const control = (label: string) =>
  page.getByRole("button", { name: label, exact: true }).query() as HTMLElement | null;

const maximized = () => document.querySelector("[data-card-layer][data-card-maximized]") !== null;

const shownTitle = (title: string) => page.getByRole("region", { name: title, exact: true });

const titleNow = () =>
  document.querySelector(`${SHOWN_ENTRY} [data-response-card]`)?.getAttribute("aria-label");

async function maximize(): Promise<void> {
  if (maximized()) return;
  await expect.poll(() => control(MAXIMIZE_LABEL)).not.toBeNull();
  await userEvent.click(control(MAXIMIZE_LABEL) as HTMLElement);
  await expect.poll(maximized).toBe(true);
}

async function restore(): Promise<void> {
  await expect.poll(() => control(RESTORE_LABEL)).not.toBeNull();
  (control(RESTORE_LABEL) as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(maximized).toBe(false);
}

/** Waits for `title` to come forward and the stage to settle, and returns whether it is maximized. */
async function arrived(title: string): Promise<boolean> {
  await expect.element(shownTitle(title)).toBeVisible();
  await stageAtRest();
  return maximized();
}

const arrow = (name: "Next card" | "Previous card") =>
  userEvent.click(page.getByRole("button", { name, exact: true }));

test("the pager brings the next card at the shown card's size, maximized or restored", async () => {
  const home = subscribed(await seededHome({ titles: TITLES }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  const read = home["inf:settings:appearance:get"];
  if (!read || typeof read === "function") throw new Error("The home reads no appearance");
  let saved: Appearance = read;
  bridge.answer("inf:settings:appearance:get", () => saved);
  bridge.answer("inf:settings:appearance:set", (appearance) => {
    saved = appearance;
    return saved;
  });
  await openSize();
  await openWindow(bridge);
  expect(await arrived(TITLES[0])).toBe(false);
  expect(saved.keepCardsMaximized ?? false).toBe(false);
  expect(saved.defaultCardSize ?? "usual").toBe("usual");

  // Section: from a card never maximized, Next brings the second at its usual size.
  await arrow("Next card");
  expect(await arrived(TITLES[1])).toBe(false);

  // Section: from a maximized card, Previous brings the first card maximized.
  await maximize();
  await arrow("Previous card");
  expect.soft(await arrived(TITLES[0]), "Previous from a maximized card").toBe(true);

  // Section: Show the next card and Show the previous card, as main hands their keys to the page, keep it maximized too.
  await maximize();
  bridge.push("inf:keyboard:command", { command: "cards.next" });
  expect.soft(await arrived(TITLES[1]), "Show the next card from a maximized card").toBe(true);
  await maximize();
  bridge.push("inf:keyboard:command", { command: "cards.previous" });
  expect.soft(await arrived(TITLES[0]), "Show the previous card from a maximized card").toBe(true);

  // Section: the new badge brings the card still new maximized.
  await maximize();
  const badge = document.querySelector<HTMLElement>('[data-card-pager] [role="status"] button');
  if (!badge) throw new Error("The pager shows no new badge");
  await userEvent.click(badge);
  expect.soft(await arrived(TITLES[2]), "the new badge from a maximized card").toBe(true);

  // Section: restored, Previous brings the second card at its usual size.
  await maximize();
  await restore();
  await arrow("Previous card");
  expect(await arrived(TITLES[1])).toBe(false);

  // Section: putting a maximized card aside still brings the next at Default card size.
  await maximize();
  await userEvent.click(control(PUT_ASIDE_LABEL) as HTMLElement);
  await expect.poll(() => shownTitle(TITLES[1]).query()).toBeNull();
  await expect.poll(() => titleNow()).toBeTruthy();
  await stageAtRest();
  expect(maximized()).toBe(false);

  // Section: with Default card size Maximized, Next from a restored card brings the next at its usual size.
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Appearance", exact: true }));
  await userEvent.click(page.getByRole("radio", { name: "Maximized", exact: true }));
  await expect.poll(() => saved.defaultCardSize).toBe("maximized");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => titleNow()).toBeTruthy();
  await stageAtRest();
  await expect.poll(maximized).toBe(true);
  const from = titleNow();
  await restore();
  await arrow("Next card");
  await expect.poll(() => titleNow()).not.toBe(from);
  await stageAtRest();
  expect
    .soft(maximized(), "Next from a restored card under Default card size Maximized")
    .toBe(false);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
