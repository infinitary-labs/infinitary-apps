import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, inCardBody, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * Reading the card at the front aloud (docs/read-aloud.md, pieces 1 and 2):
 * the window reads a card whose body is a page in a frame, sentence by
 * sentence in reading order, lights the sentence and the word being said in
 * that page under the reader's own highlight names, leaves Find's marks
 * alone, opens a folded section when the reading reaches it, and clears
 * everything when the switch goes off. The voice is a stand-in that speaks
 * nothing and ends each sentence when the test says so.
 */

const TITLE = "Add a keyboard command to the catalog";
const BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>" +
  "<details><summary>Evidence</summary><p>The keyboard journey presses it by keys.</p></details>";

const lit = (name: string) =>
  inCardBody(
    TITLE,
    (highlight: string) => {
      const marked = CSS.highlights.get(highlight);
      return marked ? [...marked].map((range) => range.toString()) : null;
    },
    name,
  );

test("the card at the front is read by sentence, lit under the reader's names and left clean when it stops", async () => {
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

    const { useShellStore } = await import("../../src/renderer/src/app/store");
    const { followCardReader, useReader } = await import("../../src/renderer/src/cards/cardReader");
    followCardReader();
    useShellStore.setState({ readAloud: true, readSpeed: 1.25 });

    // The title, then the body's sentences, in the order they are drawn.
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    expect(useReader.getState().phase).toBe("reading");
    stand.spoken.at(-1)?.end();
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("Every feature works from the keyboard.");
    expect(stand.spoken.at(-1)?.rate).toBe(1.25);
    // The sentence and the word being said are lit in the card's page, the word again under its own name, and Find's marks are not touched.
    await expect
      .poll(() => lit("inf-read"))
      .toEqual(["Every feature works from the keyboard.", "Every"]);
    expect(await lit("inf-read-current")).toEqual(["Every"]);
    expect(await lit("inf-find")).toBeNull();
    // A word boundary moves the lit word.
    stand.spoken.at(-1)?.boundary("Every feature ".length);
    await expect.poll(() => lit("inf-read-current")).toEqual(["works"]);

    stand.spoken.at(-1)?.end();
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("A new command joins the catalog with one key.");
    stand.spoken.at(-1)?.end();
    // The folded section's summary, then its words, which the reading opens.
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe("Evidence");
    stand.spoken.at(-1)?.end();
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("The keyboard journey presses it by keys.");
    expect(await inCardBody(TITLE, () => document.querySelector("details")?.open)).toBe(true);
    stand.spoken.at(-1)?.end();
    await expect.poll(() => useReader.getState().phase).toBe("waiting");
    expect(await lit("inf-read")).toBeNull();

    // Off stops at once and leaves no mark.
    useShellStore.setState({ readAloud: false });
    await expect.poll(() => useReader.getState().phase).toBe("idle");
  } finally {
    stand.restore();
  }
});
