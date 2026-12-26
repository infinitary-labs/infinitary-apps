import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { MAXIMIZE_LABEL, RESTORE_LABEL } from "../../src/renderer/src/design/cards/cardSizeWords";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { bodyDrawn, inCardBody, showCard, stageAtRest } from "./stack";
import { openWindow } from "./window";

// Issue #859: a held request's text, such as a /feedback issue body, sat in a
// box at most 240px tall that Maximize card did not grow. The approved answer:
// a maximized card in the desktop app shows the whole text, and the usual card
// keeps the design rule's 240px box, scrolled inside.

const TITLE = "Publish this problem report on GitHub?";
// The issue's own title and body, as /feedback drafted them.
const ISSUE_TITLE = "Publish preview shows the issue body in a fixed-height box with no resize";
const ISSUE_BODY = `## What happened

On a card that asks before publishing an issue to GitHub, the preview section ("Your click publishes this on GitHub, publicly, once") shows the issue body in a text box with a fixed height. A longer body scrolls inside that box, and the box has no resize handle. Only the first few paragraphs are visible at once, so reading the whole draft before approving it means scrolling a small inner area while the rest of the card has room to spare.

## What I expected

Since this preview is the last chance to read what goes out publicly under my account, I expected to see the whole body at once: either the box grows to fit its text, or it can be resized (or expanded) to show everything.

## Steps

1. Start a feedback report (or any task that drafts a GitHub issue) whose body runs past a few paragraphs.
2. Open the card that asks to send it.
3. Look at the publish preview: the body is cut off at a fixed height and only scrolls inside the box, with no way to make the box taller.

<details><summary>Diagnostics from the app</summary>

- App (this computer): Infinitary 0.8.16 · stable · direct · en
- System (this computer): macos 26.5.2 · arm64
- Other computers: windows unknown
- Phones: none
- Model connections: anthropic-claude, google-antigravity, openai-codex, xai
- Project hosts: github ×26, this computer ×5

</details>`;
/** The box's cap on a card at its usual size (the design skill's write strip). */
const CAP = 240;

type Box = { shown: number; whole: number; marked: string | null; fits: boolean };

/** Reads the box in the body's document; it runs there from its source, so it calls nothing outside itself. */
const readBox = () =>
  inCardBody(TITLE, () => {
    const pre = document.querySelector("pre[data-inf-call-body]") as HTMLElement;
    return {
      shown: pre.clientHeight,
      whole: pre.scrollHeight,
      marked: document.documentElement.getAttribute("data-inf-maximized"),
      fits: document.documentElement.scrollHeight <= window.innerHeight,
    } as Box;
  });

async function press(label: string): Promise<void> {
  const button = page.getByRole("button", { name: label, exact: true }).query() as HTMLElement;
  button.focus();
  await userEvent.keyboard("{Enter}");
  await stageAtRest();
}

test("a held request's box shows its whole text on a maximized card and 240px on the usual card", async () => {
  const bridge = fakeBridge(
    await seededHome({ title: TITLE, issueTitle: ISSUE_TITLE, issueBody: ISSUE_BODY }),
  );
  await page.viewport(1440, 900);
  await openWindow(bridge);
  await showCard(TITLE);
  await bodyDrawn(TITLE);

  const usual = await readBox();
  expect(usual.marked).toBe(null);
  expect(usual.shown).toBe(CAP);
  expect(usual.whole).toBeGreaterThan(CAP);

  await press(MAXIMIZE_LABEL);
  await expect.poll(async () => (await readBox()).marked).not.toBe(null);
  await expect
    .poll(async () => {
      const { shown, whole, fits } = await readBox();
      return shown > CAP && shown === whole && fits;
    })
    .toBe(true);

  await press(RESTORE_LABEL);
  await expect.poll(async () => (await readBox()).marked).toBe(null);
  await expect.poll(async () => (await readBox()).shown).toBe(CAP);
  expect((await readBox()).whole).toBeGreaterThan(CAP);
});
