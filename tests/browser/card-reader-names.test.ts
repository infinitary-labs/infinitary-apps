import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, inCardBody, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A mark with no name or a name the page does not take draws Find's highlight and
 * leaves the reader's (docs/read-aloud.md, "What it reads").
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

const DRAWN_BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>" +
  '<svg role="img" aria-label="One new row in the catalog" width="40" height="20"><rect width="40" height="20"/></svg>';

test("a mark with no name or a name the page does not take draws Find's highlight and leaves the reader's", async () => {
  const stand = standInVoice();
  try {
    const home = subscribed(await seededHome({ title: TITLE, body: DRAWN_BODY }));
    const bridge = fakeBridge(home);
    answerStack(bridge, home);
    await page.viewport(1280, 640);
    await openWindow(bridge);
    await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
    await bodyDrawn(TITLE);
    await stageAtRest();

    const { useShellStore } = await import("../../src/renderer/src/app/store");
    const { followCardReader } = await import("../../src/renderer/src/cards/cardReader");
    const { controllerOf } = await import("../../src/renderer/src/plugins/frames/frameFocus");
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    stand.spoken.at(-1)?.end();
    await expect
      .poll(() => lit("inf-read"))
      .toEqual(["Every feature works from the keyboard.", "Every"]);

    const frame = document.querySelector<HTMLIFrameElement>(`${SHOWN_ENTRY} iframe`);
    const controller = frame ? controllerOf(frame) : undefined;
    if (!controller) throw new Error("The card's page has no controller");
    const read = await controller.findRead();
    if (!read) throw new Error("The page gave no read for Find");
    const at = read.text.indexOf("catalog");
    const other = read.text.indexOf("command");

    // No name draws Find's own highlight.
    await controller.findMark(read.seq, [[at, at + 7]], 0, undefined);
    expect(await lit("inf-find")).toEqual(["catalog"]);
    expect(await lit("inf-read")).toEqual(["Every feature works from the keyboard.", "Every"]);

    // A name the page does not take is refused whole: no highlight of that name appears and Find's mark stays where it was.
    await controller.findMark(read.seq, [[other, other + 7]], 0, "inf-other" as never);
    expect(await lit("inf-other")).toBeNull();
    expect(await lit("inf-find")).toEqual(["catalog"]);
    expect(await lit("inf-read")).toEqual(["Every feature works from the keyboard.", "Every"]);
  } finally {
    stand.restore();
  }
});
