import { afterEach, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { privateAnyShown, startPrivateOnScreen } from "../../src/renderer/src/app/privateOnScreen";
import { FRAME_PRIVATE_ATTRIBUTE } from "../../src/shared/plugins/bridge";
import { FRAME_PRIVATE_SCRIPT } from "../../src/shared/plugins/framePrivateScript";

/**
 * A click belongs to what the pointer was released on, though a hidden detail
 * moves under it before the click arrives. On a hosted Mac a record's Open was
 * pressed and released, the card settled 19.7 px lower as the press let go, and
 * the click fell where the line above now drew the page's address: the window
 * took it as a press on that bar, and the browser view never opened
 * (tests/e2e/browser-door-page-file.spec.ts, INF-16392).
 *
 * The rows are that record's: Now, holding the address, above Open. A page in
 * a frame follows the same rule, so each case runs in the window and in a frame.
 */

const MOVE = 19.7;
const ROWS = `<div id="rows" style="font:13px/19.7px sans-serif;padding-top:40px">
  <div>Now asked you to take over its browser at <span id="address">127.0.0.1</span></div>
  <div><button id="open" type="button" style="all:unset;margin-left:240px;width:60px;height:17px">Open</button></div>
</div>`;

type Place = { name: string; draw: () => Promise<{ doc: Document; shown: () => boolean }> };

const inWindow: Place = {
  name: "the window",
  draw: async () => {
    document.body.innerHTML = ROWS;
    startPrivateOnScreen(
      () => true,
      () => {},
    );
    return { doc: document, shown: privateAnyShown };
  },
};

const inFrame: Place = {
  name: "a frame",
  draw: async () => {
    const frame = document.createElement("iframe");
    frame.title = "private-page";
    frame.style.cssText = "width:600px;height:200px;border:0";
    frame.srcdoc = `<!doctype html><html ${FRAME_PRIVATE_ATTRIBUTE}><body>${ROWS}<script>
      window.told = [];
      function post(message) { window.told.push(message); }
      ${FRAME_PRIVATE_SCRIPT}</script></body></html>`;
    const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
    document.body.replaceChildren(frame);
    await loaded;
    const page = frame.contentWindow as Window & { told?: { type: string; shown?: boolean }[] };
    return {
      doc: page.document,
      shown: () =>
        (page.told ?? []).some((each) => each.type === "private-shown" && each.shown === true),
    };
  },
};

afterEach(() => {
  document.body.replaceChildren();
});

/** Presses the middle of `id`, whose rows move by `by` once the pointer is released, before its click. */
async function pressMoving(doc: Document, id: string, by: number): Promise<number> {
  let opened = 0;
  doc.getElementById("open")?.addEventListener("click", () => {
    opened += 1;
  });
  const rows = doc.getElementById("rows") as HTMLElement;
  doc.defaultView?.addEventListener(
    "pointerup",
    () => {
      rows.style.transform = `translateY(${by}px)`;
    },
    { capture: true, once: true },
  );
  const clicked = new Promise((done) =>
    doc.defaultView?.addEventListener("click", done, { capture: true, once: true }),
  );
  if (doc === document) await userEvent.click(doc.getElementById(id) as HTMLElement);
  else await commands.clickInFrame("private-page", `#${id}`, { x: 0.5, y: 0.5 });
  await clicked;
  return opened;
}

for (const { name, draw } of [inWindow, inFrame]) {
  test(`in ${name}, a control keeps its click when an address moves under the pointer`, async () => {
    const { doc, shown } = await draw();
    // The address stands over where Open was pressed once the rows have moved.
    const address = doc.getElementById("address") as HTMLElement;
    const open = doc.getElementById("open") as HTMLElement;
    open.style.marginLeft = `${address.getBoundingClientRect().left - 10}px`;
    expect(await pressMoving(doc, "open", MOVE)).toBe(1);
    expect(shown()).toBe(false);
  });

  test(`in ${name}, a press on a hidden address shows it though the address moves away`, async () => {
    const { doc, shown } = await draw();
    expect(await pressMoving(doc, "address", MOVE)).toBe(0);
    await expect.poll(shown).toBe(true);
  });
}
