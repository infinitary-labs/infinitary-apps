import { expect, type Locator, test } from "@playwright/test";
import { ANNOTATE, POINT_AT, queuedNotesWords } from "../../src/shared/cardNotes";
import { sendKeyName } from "../../src/shared/enterKeys";
import * as m from "../../src/shared/i18n/messages.generated";
import { ANNOTATION_TITLE } from "../fixtures/cardAnnotations";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { promptInput } from "./prompt";
import { ANNOTATION_FIRSTMATE_PROMPT, cardAnnotations } from "./scenarios/cardAnnotations";
import { cardReply, shownCard } from "./stack";
import { keyboardSettings, pressKey, runFromSearch } from "./windowKeys";

/**
 * The send key (docs/composer.md, "Keys"). The user asked to customize the
 * send and newline shortcuts so Enter can be a new line; the approved choice
 * is Enter (the default), Ctrl+Enter or Alt+Enter.
 */

const SYSTEM = process.platform === "darwin" ? "mac" : "ctrl";

async function chooseSendKey(a: LaunchedApp, send: "ctrl-enter" | "alt-enter"): Promise<void> {
  await runFromSearch(a.app, a.page, "settings.keyboard");
  const choice = a.page
    .locator('[data-setting="keyboard-send-key"]')
    .getByRole("radio", { name: sendKeyName(send, SYSTEM), exact: true });
  await choice.click();
  await expect(choice).toBeChecked();
  await a.page.getByRole("button", { name: "Back", exact: true }).click();
}

/** Two lines typed with a plain Enter between them, neither of which may leave the field. */
async function typeTwoLines(field: Locator, first: string, second: string): Promise<void> {
  await field.fill(first);
  await pressKey(field, "Enter");
  await field.pressSequentially(second);
  await expect(field).toHaveValue(`${first}\n${second}`);
}

/** Whether a provider request carried these two lines as one message. */
function sent(a: LaunchedApp, first: string, second: string): boolean {
  const words = JSON.stringify(`${first}\n${second}`).slice(1, -1);
  return (a.mockProvider?.requestBodies() ?? []).some((body) => body.includes(words));
}

test("a chosen send key sends, Enter adds lines, and the choice holds until Reset", async () => {
  const scenarios = [cardAnnotations([])];
  let a = await launchApp({ withMockProvider: true, scenarios });
  const { userDataDir, homeDir } = a;
  try {
    await chooseSendKey(a, "ctrl-enter");
    const prompt = promptInput(a.page);
    await prompt.fill(ANNOTATION_FIRSTMATE_PROMPT);
    await pressKey(prompt, "Control+Enter");
    await expect(shownCard(a.page, ANNOTATION_TITLE)).toBeVisible();

    const reply = cardReply(a.page).field;
    await typeTwoLines(reply, "reply line one", "reply line two");
    expect(sent(a, "reply line one", "reply line two")).toBe(false);
    await pressKey(reply, "Control+Enter");
    await expect(reply).toHaveValue("");
    await expect.poll(() => sent(a, "reply line one", "reply line two")).toBe(true);

    await chooseSendKey(a, "alt-enter");
    await typeTwoLines(prompt, "message line one", "message line two");
    await expect(
      a.page.getByRole("button", { name: m.uiVoiceSubmit(), exact: true }),
    ).toHaveAttribute("aria-keyshortcuts", "Alt+Enter");
    expect(sent(a, "message line one", "message line two")).toBe(false);
    await pressKey(prompt, "Alt+Enter");
    await expect(prompt).toHaveValue("");
    await expect.poll(() => sent(a, "message line one", "message line two")).toBe(true);

    const note = a.page.getByRole("dialog", { name: new RegExp(`^${ANNOTATE} `) });
    await a.page.getByRole("button", { name: new RegExp(`^${POINT_AT}`) }).click();
    await cardBody(a.page, ANNOTATION_TITLE).locator("p").nth(1).dispatchEvent("click");
    const comment = note.getByRole("textbox");
    await typeTwoLines(comment, "note line one", "note line two");
    await pressKey(comment, "Alt+Enter");
    await expect(note).toHaveCount(0);
    await expect(a.page.getByText(queuedNotesWords(1), { exact: true })).toBeVisible();
    expect(sent(a, "note line one", "note line two")).toBe(false);
  } finally {
    await a.close();
  }

  a = await launchApp({ userDataDir, homeDir, withMockProvider: true, scenarios });
  try {
    const prompt = promptInput(a.page);
    await typeTwoLines(prompt, "after a restart", "still two lines");
    await prompt.fill("");

    await runFromSearch(a.app, a.page, "settings.keyboard");
    const choices = a.page.locator('[data-setting="keyboard-send-key"]').getByRole("radio");
    await expect(choices.nth(2)).toBeChecked();
    const { resetAll } = keyboardSettings(a.page);
    await resetAll.click();
    await resetAll.click();
    await expect(choices.nth(0)).toBeChecked();
    await a.page.getByRole("button", { name: "Back", exact: true }).click();

    await prompt.fill("one Enter sends again");
    await pressKey(prompt, "Enter");
    await expect(prompt).toHaveValue("");
  } finally {
    await a.close();
  }
});
