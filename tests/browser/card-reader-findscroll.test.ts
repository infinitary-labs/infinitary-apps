import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * Going to a Find match while a card is read is the person's move: the reader
 * stops following and does not pull the card away from the match
 * (docs/read-aloud.md, "What it reads").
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

test("a Find match the person goes to is not pulled away by the next spoken word", async () => {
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
    const { followCardReader } = await import("../../src/renderer/src/cards/cardReader");
    const { openCardFind, setCardFindWords } = await import(
      "../../src/renderer/src/cards/cardFind"
    );
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);

    // Find goes to a match far below the word being said.
    await new Promise((resolve) => setTimeout(resolve, 400));
    openCardFind(false);
    setCardFindWords("Paragraph 55");
    await expect.poll(() => scroller().scrollTop, { timeout: 8000 }).toBeGreaterThan(600);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const atMatch = scroller().scrollTop;

    // The next sentence is out of sight, and the card stays at the match.
    const count = stand.spoken.length;
    stand.spoken.at(-1)?.end();
    await expect.poll(() => stand.spoken.length).toBe(count + 1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(scroller().scrollTop).toBe(atMatch);
  } finally {
    stand.restore();
  }
});
