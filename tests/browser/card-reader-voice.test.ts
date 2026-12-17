import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A saved voice this computer lacks is read with the best local voice
 * (docs/read-aloud.md, "Turning it on").
 */

const TITLE = "Add a keyboard command to the catalog";
const BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>";

test("a saved voice this computer lacks is read with the best local voice", async () => {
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
    const { followCardReader } = await import("../../src/renderer/src/cards/cardReader");
    followCardReader();
    useShellStore.setState({ readVoice: "a-voice-from-another-computer", readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    expect(stand.spoken.at(-1)?.voice).toMatchObject({ voiceURI: "stand-in" });
  } finally {
    stand.restore();
  }
});
