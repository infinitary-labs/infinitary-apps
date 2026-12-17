import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A place the card restores as the reader starts is not taken for the person's
 * scroll (docs/read-aloud.md, "What it reads").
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

test("a place the card restores as the reader starts is not the person's scroll", async () => {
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
    const { moveScroller } = await import("../../src/renderer/src/cards/cardFind");
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);

    // The window puts the card's remembered place back as the reading starts, through the mover the restore and the held anchor use.
    await new Promise((resolve) => setTimeout(resolve, 500));
    moveScroller(scroller(), 600);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scroller().scrollTop).toBeGreaterThan(0);

    // The reader still follows: the first paragraph is out of sight, so it brings the card to it.
    const count = stand.spoken.length;
    stand.spoken.at(-1)?.end();
    await expect.poll(() => stand.spoken.length).toBe(count + 1);
    await expect.poll(() => scroller().scrollTop).toBe(0);
  } finally {
    stand.restore();
  }
});
