import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A scroll by the person in the card's body stops the reader pulling the card
 * back to the word, even between two word boundaries a moment apart, and Next
 * brings the following back (docs/read-aloud.md, "What it reads").
 */

const TITLE = "Add a keyboard command to the catalog";
const BODY = Array.from(
  { length: 60 },
  (_, at) => `<p style="margin:0 0 24px">Paragraph ${at + 1} says one thing.</p>`,
).join("");

const scroller = () => {
  const body = document.querySelector<HTMLElement>(`${SHOWN_ENTRY} [data-card-body]`);
  if (!body) throw new Error("The shown card drew no body");
  return body;
};

test("the reader leaves the card where the person scrolled it until a step", async () => {
  const stand = standInVoice();
  try {
    const home = subscribed(await seededHome({ title: TITLE, body: BODY }));
    const bridge = fakeBridge(home);
    answerStack(bridge, home);
    await page.viewport(1280, 480);
    await openWindow(bridge);
    await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
    await bodyDrawn(TITLE);
    await stageAtRest();

    const { useShellStore } = await import("../../src/renderer/src/app/store");
    const { followCardReader, stepReader } = await import(
      "../../src/renderer/src/cards/cardReader"
    );
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);

    // Read down the page until the reader has scrolled the card.
    for (let i = 0; i < 40 && scroller().scrollTop === 0; i++) {
      const count = stand.spoken.length;
      stand.spoken.at(-1)?.end();
      await expect.poll(() => stand.spoken.length).toBe(count + 1);
    }
    await expect.poll(() => scroller().scrollTop).toBeGreaterThan(0);

    // The person scrolls back to the top the next word boundary does not pull the card away.
    await new Promise((resolve) => setTimeout(resolve, 400));
    scroller().scrollTop = 0;
    await new Promise((resolve) => setTimeout(resolve, 100));
    stand.spoken.at(-1)?.boundary(0);
    stand.spoken.at(-1)?.boundary(4);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(scroller().scrollTop).toBe(0);

    // A step brings the card back to the voice.
    stepReader(1);
    await expect.poll(() => scroller().scrollTop).toBeGreaterThan(0);
  } finally {
    stand.restore();
  }
});
