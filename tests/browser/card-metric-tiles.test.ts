import { expect, it } from "vitest";
import { phoneTextRule } from "../../ios/Infinitary/CardRuntime/textSize";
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

/** A caption with a word of emphasis, which is not the tile's display number. */
const EMPHASIZED = "files <strong>skipped</strong>";

/** A test name, which has no space or hyphen to break at. */
const UNBROKEN = "test_checkout_flow_retries_after_timeout";

/** Made-up long numbers, which a tile has to hold on one line. */
const LONG = [
  ["1,284,310", "files read"],
  ["1,234,567", "lines checked"],
  ["$1,234.56", "made-up total"],
  ["99,999", "retries"],
  ["60 s", "average build time"],
] as const;

/** Captions come bare, as the card guide writes them, or in mono as the reported figure had them. */
async function draw(
  width: number,
  captions: readonly string[],
  captionClass: string,
  figures: readonly (readonly [string, string])[] = TILES,
  extraStyle = "",
) {
  const body = `<div class="inf-metrics">${figures
    .map(
      ([value], i) =>
        `<div class="inf-panel"><strong>${value}</strong><div class="${captionClass}">${captions[i]}</div></div>`,
    )
    .join("")}</div>`;
  const frame = document.createElement("iframe");
  frame.style.cssText = `width:${width}px;height:600px;border:0`;
  frame.srcdoc = `<!doctype html><html data-theme="light"><head><style>${frameStylesheet()}\n${appFonts}\nbody{margin:0;padding:0}${extraStyle}</style></head><body>${body}</body></html>`;
  const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
  document.body.replaceChildren(frame);
  await loaded;
  const doc = frame.contentDocument as Document;
  await doc.fonts.ready;
  const tiles = [...doc.querySelectorAll(".inf-panel")];
  const top = tiles[0]?.getBoundingClientRect().top;
  const emphasis = [...doc.querySelectorAll(".inf-panel > div strong")].map((word) => {
    const style = getComputedStyle(word);
    return { display: style.display, type: style.fontSize };
  });
  const numbers = tiles.map((tile) => {
    const box = tile.getBoundingClientRect();
    const range = doc.createRange();
    range.selectNodeContents(tile.firstElementChild as Element);
    const rects = [...range.getClientRects()];
    return {
      lines: new Set(rects.map((r) => Math.round(r.top))).size,
      spill: Math.max(0, ...rects.map((r) => Math.max(box.left - r.left, r.right - box.right))),
    };
  });
  return {
    numbers,
    emphasis,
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
  const captions: readonly string[] = TILES.map(([, words]) => words);
  // The full 750px column holds all five; a card dragged narrow (430px) and a phone's (320px) hold two.
  for (const [width, columns] of [
    [750, 5],
    [430, 2],
    [320, 2],
  ] as const) {
    for (const [captionClass, words] of [
      ["", captions.with(0, EMPHASIZED)],
      ["inf-mono", captions.with(3, UNBROKEN)],
    ] as const) {
      const drawn = await draw(width, words, captionClass);
      expect(drawn, `${width}px ${captionClass}`).toEqual({
        numbers: expect.any(Array),
        emphasis: captionClass ? [] : [{ display: "inline", type: "12.5px" }],
        columns,
        spill: [0, 0, 0, 0, 0],
        type: ["12.5px", "12.5px", "12.5px", "12.5px", "12.5px"],
      });
    }
  }
});

it("keeps a long number whole and inside its tile, from a full card to a phone's", async () => {
  for (const count of [3, 5]) {
    const figures = LONG.slice(0, count);
    for (const width of [750, 510, 350, 320]) {
      const drawn = await draw(
        width,
        figures.map(([, words]) => words),
        "",
        figures,
      );
      expect(drawn, `${count} tiles at ${width}px`).toMatchObject({
        numbers: figures.map(() => ({ lines: 1, spill: 0 })),
        spill: figures.map(() => 0),
      });
    }
  }
});

it("keeps a number wider than the card inside its tile, scrolling to its last digit", async () => {
  // The largest standard text size on a phone, Large's 17 points raised to 23 over the Mac's 14.
  await draw(320, ["bytes read"], "", [["1,234,567,890", "bytes read"]], phoneTextRule(23 / 14));
  const doc = document.querySelector("iframe")?.contentDocument as Document;
  const tile = doc.querySelector(".inf-panel") as HTMLElement;
  const number = tile.firstElementChild as HTMLElement;
  const digits = doc.createRange();
  digits.selectNodeContents(number);
  expect(tile.getBoundingClientRect().right).toBeLessThanOrEqual(320);
  expect(digits.getClientRects()).toHaveLength(1);
  expect(digits.getBoundingClientRect().right).toBeGreaterThan(
    number.getBoundingClientRect().right,
  );
  expect(getComputedStyle(number).overflowX).toBe("auto");
  number.scrollLeft = number.scrollWidth;
  expect(digits.getBoundingClientRect().right).toBeLessThanOrEqual(
    number.getBoundingClientRect().right + 1,
  );
});
