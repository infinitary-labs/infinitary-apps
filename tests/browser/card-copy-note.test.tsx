import { expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { ANNOTATE, NOTE_COMMENT_LABEL, POINT_AT } from "../../src/shared/cardNotes";
import { COPY_CARD_TITLE, COPY_EMAIL_GREETING, COPY_EMAIL_MARKUP } from "../fixtures/cardCopy";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { bodyDrawn, inCardBody, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Intent: the review of issue #501's Copy button. The bridge draws the button inside the email it
 * copies, yet a note on the email quotes and counts only the words the card wrote: the crewmate
 * reads a note's words and character offsets against the card's body, which holds no button.
 */
test("a note on an email with a Copy button quotes and counts only the email's own words", async () => {
  await openSize();
  await openWindow(fakeBridge(await seededHome()));
  await bodyDrawn(COPY_CARD_TITLE);
  await stageAtRest();
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const frame = `${COPY_CARD_TITLE} body`;
  await expect
    .poll(() =>
      inCardBody(COPY_CARD_TITLE, () =>
        Boolean(document.querySelector("blockquote > [data-inf-copy-button]")),
      ),
    )
    .toBe(true);

  // Words selected at the email's start sit at its first characters, after the button.
  await commands.dragAcrossWordsInFrame(frame, "blockquote p", COPY_EMAIL_GREETING);
  await expect
    .element(page.getByRole("button", { name: new RegExp(`^${ANNOTATE}`) }))
    .toBeVisible();
  expect(useShellStore.getState().annotationOffer?.note).toMatchObject({
    kind: "text",
    excerpt: COPY_EMAIL_GREETING,
    span: { start: 0, end: COPY_EMAIL_GREETING.length },
  });
  // The note's offsets light the same words they were counted from.
  await userEvent.keyboard("{Tab}");
  const comment = page.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
  await expect.element(comment).toBeVisible();
  await expect
    .poll(() =>
      inCardBody(COPY_CARD_TITLE, () =>
        Array.from(CSS.highlights.get("inf-point") ?? []).map((range) => range.toString()),
      ),
    )
    .toEqual([COPY_EMAIL_GREETING]);
  await userEvent.keyboard("{Escape}");
  await expect.element(comment).not.toBeInTheDocument();

  // Pointing at the whole email quotes the email as the card wrote it.
  const written = document.createElement("template");
  written.innerHTML = COPY_EMAIL_MARKUP;
  await userEvent.click(page.getByRole("button", { name: new RegExp(`^${POINT_AT}`) }));
  await commands.clickWordsInFrame(frame, "blockquote p", COPY_EMAIL_GREETING);
  await expect.element(comment).toBeVisible();
  expect(useShellStore.getState().annotationPick?.note).toMatchObject({
    kind: "quote",
    excerpt: written.content.textContent,
  });
});
