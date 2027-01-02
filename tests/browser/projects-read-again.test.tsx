import * as m from "@shared/i18n/messages.generated";
import { beforeAll, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Settings -> Projects when its two first reads fail (issue #3673): the list
 * and the projects folder each say why with Try again, and each Try again,
 * pressed from the keyboard, hands the focus to Add project while it reads,
 * so a read refused once more can be pressed again at once, and the list,
 * the folder line and the New project form show what the read answered.
 */

const FOLDER = "/Users/sam/Projects";

/** Whether each read answers now, and how often it was asked. */
let listCarries = false;
let folderCarries = false;
let listAsked = 0;
let folderAsked = 0;

const box = () => document.querySelector<HTMLElement>("[data-add-project]")?.parentElement;
const listRetry = () => document.querySelector<HTMLButtonElement>("[data-projects-retry] button");
const folderRetry = () =>
  document.querySelector<HTMLButtonElement>("[data-projects-folder-retry] button");
const addProject = () => document.querySelector<HTMLButtonElement>("[data-add-project-open]");
const folderPath = () => document.querySelector("[data-projects-folder-path]")?.textContent ?? null;

/** Reaches `target` with Tab, or Shift+Tab when `back`, as a person with no pointer does, and presses Enter. */
async function pressFromKeyboard(target: () => HTMLElement | null, back = false): Promise<void> {
  for (let stops = 0; document.activeElement !== target(); stops += 1) {
    if (stops > 60) throw new Error("Tab never reached Try again");
    await userEvent.keyboard(back ? "{Shift>}{Tab}{/Shift}" : "{Tab}");
  }
  await userEvent.keyboard("{Enter}");
}

beforeAll(async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:repos:list", () => {
    listAsked += 1;
    if (listCarries) return Promise.resolve([]);
    return Promise.reject(new Error("The first mate did not answer."));
  });
  bridge.answer("inf:repos:folder", () => {
    folderAsked += 1;
    if (folderCarries) return Promise.resolve({ path: FOLDER, custom: true });
    return Promise.reject(new Error("The first mate did not answer."));
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Projects", exact: true }));
});

test("the list's Try again keeps the keyboard's place through a refusal and an answer", async () => {
  await expect.poll(() => listRetry()).not.toBeNull();
  expect(box()?.textContent).not.toContain(m.settingsProjectsEmpty());

  const before = listAsked;
  await pressFromKeyboard(listRetry);
  await expect.poll(() => listAsked).toBeGreaterThan(before);
  // Refused again: Try again is back, and Add project, beside it, holds the focus it handed on.
  await expect.poll(() => listRetry()?.disabled).toBe(false);
  expect(document.activeElement).toBe(addProject());
  expect(box()?.textContent).not.toContain(m.settingsProjectsEmpty());

  listCarries = true;
  await pressFromKeyboard(listRetry, true);
  await expect.poll(() => box()?.textContent).toContain(m.settingsProjectsEmpty());
  expect(listRetry()).toBeNull();
  expect(document.activeElement).toBe(addProject());
});

test("the folder's Try again keeps the keyboard's place, and the New project form takes the folder it reads", async () => {
  // With no project listed, Add project's choices and the folder line show at once.
  await expect.poll(() => folderRetry()).not.toBeNull();
  expect(folderPath()).toBeNull();

  const before = folderAsked;
  await pressFromKeyboard(folderRetry);
  await expect.poll(() => folderAsked).toBeGreaterThan(before);
  await expect.poll(() => folderRetry()?.disabled).toBe(false);
  expect(document.activeElement).toBe(addProject());
  expect(folderPath()).toBeNull();

  folderCarries = true;
  await pressFromKeyboard(folderRetry);
  await expect.poll(folderPath).toBe(FOLDER);
  expect(folderRetry()).toBeNull();
  expect(document.activeElement).toBe(addProject());

  await userEvent.click(page.getByRole("button", { name: m.settingsAddProjectNew(), exact: true }));
  // The form's own words, not the folder line's, name the folder the tab read.
  await expect
    .poll(() =>
      [...document.querySelectorAll("[data-add-project] form p")].map((p) => p.textContent),
    )
    .toEqual([expect.stringContaining(FOLDER)]);
});
