import type { Appearance } from "@shared/preferences";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { STAGE_MILESTONES } from "../../src/renderer/src/cards/stageMarks";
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
 * the same way. With Keep cards maximized off, the arrows, Show the previous
 * card, Show the next card and the new badge bring the next card maximized
 * from a maximized card and at its usual size from a restored one, even with
 * Default card size at Maximized; putting a card aside still follows Default
 * card size. A prepared card the pager brings at another size draws again at
 * that size before it shows (docs/renderer.md, "Maximized cards").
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

/**
 * Whether `title`, once it has come forward, is maximized. The stage keeps the
 * leaving drawing until the selected card is ready, so the size is read once
 * the stage is at rest rather than when the title first shows.
 */
async function arrived(title: string): Promise<boolean> {
  await expect.element(shownTitle(title)).toBeVisible();
  await stageAtRest();
  return maximized();
}

const arrow = (name: "Next card" | "Previous card") =>
  userEvent.click(page.getByRole("button", { name, exact: true }));

async function newBadge(): Promise<void> {
  const badge = document.querySelector<HTMLElement>('[data-card-pager] [role="status"] button');
  if (!badge) throw new Error("The pager shows no new badge");
  await userEvent.click(badge);
}

const stageMarks = () =>
  performance
    .getEntriesByType("mark")
    .filter((mark) => mark.name.startsWith("stage:"))
    .map((mark) => ({
      name: mark.name.slice("stage:".length),
      detail: ((mark as PerformanceMark).detail ?? {}) as { slot?: string; outcome?: string },
    }));

const clearStageMarks = () => {
  for (const name of STAGE_MILESTONES) performance.clearMarks(`stage:${name}`);
};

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
  bridge.answer("inf:conversation:thread", { rounds: [], more: false });
  await openSize();
  await openWindow(bridge);
  expect(await arrived(TITLES[0])).toBe(false);
  expect(saved.keepCardsMaximized ?? false).toBe(false);
  expect(saved.defaultCardSize ?? "usual").toBe("usual");

  // Section: the new badge brings the prepared next card maximized, drawn again at that size before it shows.
  // The card it brings is the one a close would bring, prepared beside the shown one once drawn.
  await expect
    .poll(
      () =>
        new Set(stageMarks().flatMap((mark) => (mark.name === "drawn" ? [mark.detail.slot] : [])))
          .size,
    )
    .toBe(2);
  await maximize();
  await stageAtRest();
  clearStageMarks();
  await newBadge();
  expect.soft(await arrived(TITLES[1]), "the new badge from a maximized card").toBe(true);
  const marks = stageMarks();
  expect
    .soft(
      marks.find((mark) => mark.name === "select")?.detail.outcome,
      "the prepared drawing is stale at the new size",
    )
    .toBe("stale");
  const visible = marks.findIndex((mark) => mark.name === "visible");
  const slot = marks[visible]?.detail.slot;
  expect
    .soft(
      marks.some((mark) => mark.name === "promote" && mark.detail.slot === slot),
      "the prepared card comes forward",
    )
    .toBe(true);
  const drawn = marks.findIndex((mark) => mark.name === "drawn" && mark.detail.slot === slot);
  expect
    .soft(drawn, "the prepared card draws again at the maximized size")
    .toBeGreaterThanOrEqual(0);
  expect.soft(drawn, "that drawing comes before it shows").toBeLessThan(visible);

  // Section: from a maximized card, Previous brings the first card maximized.
  await arrow("Previous card");
  expect.soft(await arrived(TITLES[0]), "Previous from a maximized card").toBe(true);

  // Section: Show the next card and Show the previous card, as main hands their keys to the page, keep it maximized too.
  bridge.push("inf:keyboard:command", { command: "cards.next" });
  expect.soft(await arrived(TITLES[1]), "Show the next card from a maximized card").toBe(true);
  bridge.push("inf:keyboard:command", { command: "cards.previous" });
  expect.soft(await arrived(TITLES[0]), "Show the previous card from a maximized card").toBe(true);

  // Section: from the maximized conversation, Show the next card goes back to the card it held, maximized.
  await restore();
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openConversation();
  await expect.poll(() => document.querySelector("[data-conversation]")).not.toBeNull();
  await stageAtRest();
  expect(maximized()).toBe(false);
  await maximize();
  bridge.push("inf:keyboard:command", { command: "cards.next" });
  expect
    .soft(await arrived(TITLES[0]), "Show the next card from the maximized conversation")
    .toBe(true);

  // Section: restored, Next brings the second card at its usual size.
  await restore();
  await arrow("Next card");
  expect(await arrived(TITLES[1])).toBe(false);

  // Section: with Default card size Maximized, the new badge from a restored card brings the card still new at its usual size.
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Appearance", exact: true }));
  await userEvent.click(page.getByRole("radio", { name: "Maximized", exact: true }));
  await expect.poll(() => saved.defaultCardSize).toBe("maximized");
  await userEvent.keyboard("{Escape}");
  await expect.element(shownTitle(TITLES[1])).toBeVisible();
  await stageAtRest();
  await expect.poll(maximized).toBe(true);
  await restore();
  await newBadge();
  expect
    .soft(await arrived(TITLES[2]), "the new badge from a restored card under Default Maximized")
    .toBe(false);

  // Section: with Default card size Maximized, Next from a restored card brings the next at its usual size.
  await arrow("Next card");
  expect
    .soft(await arrived(TITLES[0]), "Next from a restored card under Default Maximized")
    .toBe(false);

  // Section: putting a restored card aside still brings the next at Default card size, maximized.
  await userEvent.click(control(PUT_ASIDE_LABEL) as HTMLElement);
  await expect.poll(() => shownTitle(TITLES[0]).query()).toBeNull();
  await expect.poll(() => titleNow()).toBeTruthy();
  await stageAtRest();
  expect(maximized(), "the card after a put-aside one follows Default card size").toBe(true);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
