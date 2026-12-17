import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * Another sound, or a call with the first mate, pauses the reader, which holds the pause until the sound ends
 * and then carries on with the same sentence (docs/read-aloud.md, "One sound at a time").
 */

const TITLE = "Add a keyboard command to the catalog";
const BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>";

test("a card's clip pauses the reader until it ends, then the same sentence is said again", async () => {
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
    const { useCardSound } = await import("../../src/renderer/src/cards/playingSound");
    const { followCardReader, stepReader, useReader } = await import(
      "../../src/renderer/src/cards/cardReader"
    );
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    stepReader(1);
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("Every feature works from the keyboard.");

    useCardSound.setState({ playing: true });
    await expect.poll(() => useReader.getState().phase).toBe("paused");
    const said = stand.spoken.length;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(stand.spoken.length).toBe(said);
    expect(useReader.getState()).toMatchObject({ phase: "paused", index: 1 });

    useCardSound.setState({ playing: false });
    await expect.poll(() => stand.spoken.length).toBe(said + 1);
    expect(stand.spoken.at(-1)?.text).toBe("Every feature works from the keyboard.");
    expect(useReader.getState()).toMatchObject({ phase: "reading", index: 1 });

    // A call with the first mate has an open microphone: the reader holds until it ends.
    const { useCallStore } = await import("../../src/renderer/src/call/callController");
    useCallStore.setState({ state: "live" });
    await expect.poll(() => useReader.getState().phase).toBe("paused");
    const saidOnCall = stand.spoken.length;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(stand.spoken.length).toBe(saidOnCall);
    useCallStore.setState({ state: "idle" });
    await expect.poll(() => stand.spoken.length).toBe(saidOnCall + 1);
    expect(useReader.getState()).toMatchObject({ phase: "reading", index: 1 });
  } finally {
    stand.restore();
  }
});
