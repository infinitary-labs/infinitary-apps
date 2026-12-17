import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A card read to its end is not read again when its page is redrawn with the
 * same words (docs/read-aloud.md, "What it reads").
 */

const TITLE = "Add a keyboard command to the catalog";
const BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>";

test("a theme change after the last sentence does not read the card again", async () => {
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
    useShellStore.setState({ readAloud: true });
    // Three sentences: the title and the two of the body.
    for (let at = 0; at < 3; at += 1) {
      await expect.poll(() => stand.spoken.length).toBe(at + 1);
      stand.spoken.at(-1)?.end();
    }
    await expect.poll(() => useReader.getState().phase).toBe("waiting");
    const said = stand.spoken.length;

    const found = document.querySelector<HTMLIFrameElement>(`${SHOWN_ENTRY} iframe`);
    if (!found) throw new Error("The shown card drew no page");
    found.srcdoc = `${found.srcdoc}<!-- a theme change -->`;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(stand.spoken.length).toBe(said);
    expect(useReader.getState().phase).toBe("waiting");
  } finally {
    stand.restore();
  }
});
