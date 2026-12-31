import { expect, it } from "vitest";
import appFonts from "../../src/renderer/src/design/tokens/fonts.css?inline";
import { frameStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

/**
 * The bug this holds: number tiles drawn as SVG ran their captions into each other, because SVG text
 * never wraps. New cards draw them with the frame's `inf-metrics` layout, at every card width.
 */

/** Made-up captions with the reported figure's lengths (13, 27, 25, 26 and 18 characters). */
const TILES = [
  ["0", "files skipped"],
  ["0", "lint, types, snapshot tests"],
  ["1", "main suite: checkout.flow"],
  ["1", "saved file: summary-report"],
  ["60 s", "average build time"],
] as const;

/** A test name, which has no space or hyphen to break at. */
const UNBROKEN = "test_checkout_flow_retries_after_timeout";

async function draw(width: number, captions: readonly string[]) {
  const body = `<div class="inf-metrics">${TILES.map(
    ([value], i) =>
      `<div class="inf-panel"><strong>${value}</strong><div class="inf-mono">${captions[i]}</div></div>`,
  ).join("")}</div>`;
  const frame = document.createElement("iframe");
  frame.style.cssText = `width:${width}px;height:600px;border:0`;
  frame.srcdoc = `<!doctype html><html data-theme="light"><head><style>${frameStylesheet()}\n${appFonts}\nbody{margin:0;padding:0}</style></head><body>${body}</body></html>`;
  const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
  document.body.replaceChildren(frame);
  await loaded;
  const doc = frame.contentDocument as Document;
  await doc.fonts.ready;
  const tiles = [...doc.querySelectorAll(".inf-panel")];
  const top = tiles[0]?.getBoundingClientRect().top;
  return {
    columns: tiles.filter((tile) => tile.getBoundingClientRect().top === top).length,
    spill: tiles.map((tile) => {
      const box = tile.getBoundingClientRect();
      const range = doc.createRange();
      range.selectNodeContents(tile.lastElementChild as Element);
      return Math.max(
        0,
        ...[...range.getClientRects()].map((r) => Math.max(box.left - r.left, r.right - box.right)),
      );
    }),
    type: tiles.map((tile) => getComputedStyle(tile.lastElementChild as Element).fontSize),
  };
}

it("keeps every number tile's caption inside its tile, at readable size, from a full card to a phone's", async () => {
  const captions = TILES.map(([, words]) => words);
  // The full 750px column holds all five; a card dragged narrow (430px) and a phone's (320px) hold two.
  for (const [width, columns] of [
    [750, 5],
    [430, 2],
    [320, 2],
  ] as const) {
    for (const words of [captions, captions.with(3, UNBROKEN)]) {
      const drawn = await draw(width, words);
      expect(drawn, `${width}px`).toEqual({
        columns,
        spill: [0, 0, 0, 0, 0],
        type: ["12.5px", "12.5px", "12.5px", "12.5px", "12.5px"],
      });
    }
  }
});
