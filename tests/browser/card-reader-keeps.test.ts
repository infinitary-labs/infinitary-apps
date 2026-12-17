import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, inCardBody, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * What the reader keeps while it moves through a card (docs/read-aloud.md):
 * it waits for a body that is still mounting, a click on the body starts the
 * reading while the title is said and after the last sentence, going Back to
 * the title and on again lights the body's words with Find's next match
 * still working, and the reader goes quiet when the last local voice goes.
 */

const TITLE = "Add a keyboard command to the catalog";
const BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>";

const lit = (name: string) =>
  inCardBody(
    TITLE,
    (highlight: string) => {
      const marked = CSS.highlights.get(highlight);
      return marked ? [...marked].map((range) => range.toString()) : null;
    },
    name,
  );

/** A click on the body's words from `word` on, as a person's click reaches the page. */
const clickBodyWord = (word: string) =>
  inCardBody(
    TITLE,
    (target: string) => {
      const text = document.querySelector("p")?.firstChild;
      if (!text) throw new Error("The card's page drew no words");
      const at = (text.textContent ?? "").indexOf(target);
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + target.length);
      const box = range.getBoundingClientRect();
      document.querySelector("p")?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2,
        }),
      );
    },
    word,
  );

test("the reader waits for a mounting body, clicks start it while the title is said and after the end, Back then Next lights again beside Find, and no voice leaves it waiting", async () => {
  const stand = standInVoice();
  try {
    const home = subscribed(await seededHome({ title: TITLE, body: BODY }));
    const bridge = fakeBridge(home);
    answerStack(bridge, home);
    await page.viewport(1280, 640);
    await openWindow(bridge);
    await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
    await bodyDrawn(TITLE);
    await stageAtRest();

    // The app draws this marker while a scripted body's page is not mounted: the card is not read by its title alone.
    const pending = document.createElement("div");
    pending.setAttribute("data-frame-mount-pending", "");
    document.querySelector(`${SHOWN_ENTRY} [data-card-body]`)?.append(pending);
    const { useShellStore } = await import("../../src/renderer/src/app/store");
    const { followCardReader, stepReader, useReader } = await import(
      "../../src/renderer/src/cards/cardReader"
    );
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(stand.spoken).toEqual([]);
    pending.remove();
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);

    // A click on the body while the title is said starts the reading there.
    await clickBodyWord("catalog");
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("A new command joins the catalog with one key.");

    // Back to the title and on again: the body's words are lit again, and Find's next match works beside them.
    stepReader(-1);
    stepReader(-1);
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    stepReader(1);
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("Every feature works from the keyboard.");
    await expect
      .poll(() => lit("inf-read"))
      .toEqual(["Every feature works from the keyboard.", "Every"]);
    await userEvent.click(page.getByRole("button", { name: m.uiCardFind(), exact: true }));
    await userEvent.fill(
      page.getByRole("textbox", { name: m.uiCardFindField(), exact: true }),
      "a",
    );
    await expect.poll(async () => (await lit("inf-find"))?.length ?? 0).toBeGreaterThan(1);
    await userEvent.keyboard("{Enter}");
    // The step moved Find's current match (the title's, first), while the reader's marks stand in the page.
    await expect
      .poll(() => document.querySelector("[data-card-find-count]")?.textContent ?? "")
      .toMatch(/^2\D/);
    expect(await lit("inf-read")).not.toBeNull();

    // After the last sentence the reader waits, and a click on a sentence reads it again.
    const last = stand.spoken.length;
    stand.spoken.at(-1)?.end();
    await expect.poll(() => stand.spoken.length).toBe(last + 1);
    stand.spoken.at(-1)?.end();
    await expect.poll(() => useReader.getState().phase).toBe("waiting");
    await clickBodyWord("Every");
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("Every feature works from the keyboard.");

    // The last local voice goes: the next sentence is not spoken and the reader shows as waiting.
    const said = stand.spoken.length;
    stand.loseVoices();
    stand.spoken.at(-1)?.end();
    await expect.poll(() => useReader.getState().phase).toBe("waiting");
    expect(stand.spoken.length).toBe(said);

    // The voice comes back: the card is read again from its start without a new press.
    stand.gainVoices();
    await expect.poll(() => stand.spoken.length).toBeGreaterThan(said);
    expect(stand.spoken.at(-1)?.text).toBe(TITLE);
    await expect.poll(() => useReader.getState().phase).toBe("reading");
  } finally {
    stand.restore();
  }
});
