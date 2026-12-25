import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { notesWindow } from "./notesPanel";
import { openSize, openWindow } from "./window";

/**
 * The person's ask: a panel's row in Settings → Panels shows too many
 * options, so they go in a ⋯ menu. The row itself drags on a press that
 * moves, collapses its panel on Enter and moves focus on an arrow, so the
 * menu works only where the row leaves its button and its items those inputs.
 */

const row = () =>
  document.querySelector<HTMLElement>('[data-panels-settings] [data-panels-row="notes"]');
const more = () => row()?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]') as HTMLElement;
const menu = () => page.getByRole("menu", { name: m.settingsPanelsRowActions({ title: "Notes" }) });
const picker = () => document.querySelector('[data-panels-picker="notes"]');
const state = () => row()?.getAttribute("data-panels-state");

async function openPanels(): Promise<void> {
  await openSize();
  await openWindow(notesWindow(() => ({ refused: "other-version" })));
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: m.panelSettingsPanels(), exact: true }));
  await expect.poll(row).not.toBeNull();
}

test("a press on a panel row's ⋯ that slides before it lets go opens the menu and never lifts the row", async () => {
  await openPanels();
  const box = more().getBoundingClientRect();
  const at = { clientX: box.left + 4, clientY: box.top + 12 };
  const slid = { clientX: at.clientX + 14, clientY: at.clientY };
  const send = (type: string, point: typeof at) =>
    more().dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        ...point,
      }),
    );
  send("pointerdown", at);
  send("pointermove", slid);
  const lifted = document.documentElement.hasAttribute("data-panel-dragging");
  send("pointerup", slid);
  // The browser's click follows the release at once, on the button both ends were on.
  more().click();
  expect(lifted).toBe(false);
  await expect.element(menu()).toBeVisible();
});

test("Enter on a panel row's ⋯ opens the menu, and the arrows and Enter inside it pick an option without collapsing the panel", async () => {
  await openPanels();
  const before = state();
  more().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(menu()).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{ArrowUp}{Enter}");
  await expect.poll(picker).not.toBeNull();
  expect(state()).toBe(before);
});

test("an arrow pressed before a panel row's menu has taken focus stays the menu's and never moves to the next row", async () => {
  await openPanels();
  more().click();
  await expect.element(menu()).toBeVisible();
  // The journey's failure on a fast Mac: the arrow found focus still on the ⋯.
  more().focus();
  await userEvent.keyboard("{ArrowDown}");
  // The row moves focus a frame after its key, so the frame after that one has seen it.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
});
