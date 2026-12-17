import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, inCardBody, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A theme change redraws a card's page with the same words, a revision changes
 * them (docs/read-aloud.md, "What it reads").
 */

const TITLE = "Add a keyboard command to the catalog";
const lit = (name: string) =>
  inCardBody(
    TITLE,
    (highlight: string) => {
      const marked = CSS.highlights.get(highlight);
      return marked ? [...marked].map((range) => range.toString()) : null;
    },
    name,
  );
const BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>";

test("a theme change keeps a paused reading where it was, and a page with other words starts it over", async () => {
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
    const { followCardReader, stepReader, toggleReaderPause, useReader } = await import(
      "../../src/renderer/src/cards/cardReader"
    );
    const frame = () => {
      const found = document.querySelector<HTMLIFrameElement>(`${SHOWN_ENTRY} iframe`);
      if (!found) throw new Error("The shown card drew no page");
      return found;
    };
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    stepReader(1);
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("Every feature works from the keyboard.");
    toggleReaderPause();
    expect(useReader.getState().phase).toBe("paused");
    const said = stand.spoken.length;

    // A theme change draws the same words again: the reader stays paused on the same sentence, lit again.
    frame().srcdoc = `${frame().srcdoc}<!-- a theme change -->`;
    await expect
      .poll(async () => (await lit("inf-read"))?.[0], { timeout: 8000 })
      .toBe("Every feature works from the keyboard.");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(stand.spoken.length).toBe(said);
    expect(useReader.getState()).toMatchObject({ phase: "paused", index: 1 });

    // A revision with other words starts the card over from its title.
    frame().srcdoc = frame().srcdoc.replace("A new command", "A newer command");
    await expect.poll(() => stand.spoken.at(-1)?.text, { timeout: 8000 }).toBe(TITLE);
    expect(useReader.getState().phase).toBe("reading");
  } finally {
    stand.restore();
  }
});
