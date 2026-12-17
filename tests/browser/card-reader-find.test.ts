import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { standInVoice } from "./readerVoice";
import { answerStack, bodyDrawn, inCardBody, stageAtRest } from "./stack";
import { openWindow } from "./window";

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

// While the card is read, Find's own marks stand, a drawing's label is a sentence
// of its own, and a click on a body sentence starts the reading there.
const DRAWN_BODY =
  "<p>Every feature works from the keyboard. A new command joins the catalog with one key.</p>" +
  '<svg role="img" aria-label="One new row in the catalog" width="40" height="20"><rect width="40" height="20"/></svg>';

test("Find's marks stand while the card is read, a drawing's label is read, and a click on a sentence starts there", async () => {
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

    await userEvent.click(page.getByRole("button", { name: m.uiCardFind(), exact: true }));
    const field = page.getByRole("textbox", { name: m.uiCardFindField(), exact: true });
    await userEvent.fill(field, "keyboard");
    await expect.poll(() => lit("inf-find")).toEqual(["keyboard"]);

    const { useShellStore } = await import("../../src/renderer/src/app/store");
    const { followCardReader } = await import("../../src/renderer/src/cards/cardReader");
    followCardReader();
    useShellStore.setState({ readAloud: true });
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe(TITLE);
    stand.spoken.at(-1)?.end();
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("Every feature works from the keyboard.");
    // Reading drew its own marks, and Find's are still there.
    await expect.poll(() => lit("inf-read")).not.toBeNull();
    expect(await lit("inf-find")).toEqual(["keyboard"]);

    // A click on the second sentence starts the reading there.
    await inCardBody(TITLE, () => {
      const text = document.querySelector("p")?.firstChild;
      if (!text) throw new Error("The card's page drew no words");
      const at = (text.textContent ?? "").indexOf("catalog");
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 3);
      const box = range.getBoundingClientRect();
      document.querySelector("p")?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2,
        }),
      );
    });
    await expect
      .poll(() => stand.spoken.at(-1)?.text)
      .toBe("A new command joins the catalog with one key.");
    stand.spoken.at(-1)?.end();
    // The drawing's label is a sentence of its own.
    await expect.poll(() => stand.spoken.at(-1)?.text).toBe("One new row in the catalog");
  } finally {
    stand.restore();
  }
});
