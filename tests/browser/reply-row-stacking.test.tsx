import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { ResponseCard } from "../../src/renderer/src/design/cards/ResponseCard";

/**
 * A reply row keeps its field and buttons side by side whenever they fit
 * (design skill `components/cards/ResponseCard.prompt.md`, the reply row),
 * judged by layout widths: a card's entrance scale and a scrollbar that
 * takes room must neither make a card with room to spare stack nor hide a
 * card with none.
 */

const FIELD_BASIS = 240;
const BUTTON = 100;
const SPARE = 5;

function mount(width: number) {
  const host = document.createElement("div");
  // The stage's depth scale, and a classic scrollbar on the reply row.
  host.style.cssText =
    "--space-1: 4px; --space-2: 8px; --space-3: 12px; transform: scale(0.97); transform-origin: 0 0; width: max-content";
  const sheet = document.createElement("style");
  sheet.textContent = "[data-card-reply-row]::-webkit-scrollbar { width: 15px; }";
  document.head.append(sheet);
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      <ResponseCard
        title="Choose"
        width={width}
        comment={<div style={{ height: 24 }} />}
        actions={
          <>
            <button type="button" style={{ width: BUTTON }}>
              One
            </button>
            <button type="button" style={{ width: BUTTON }}>
              Two
            </button>
          </>
        }
      />,
    ),
  );
  const row = host.querySelector("[data-card-reply-row]") as HTMLElement;
  return {
    row,
    unmount() {
      root.unmount();
      host.remove();
      sheet.remove();
    },
  };
}

const direction = (row: HTMLElement) => getComputedStyle(row).flexDirection;

test("a reply row with a few pixels to spare stays side by side under a scale and a scrollbar, and stacks with none", async () => {
  const wide = mount(900);
  await expect.poll(() => direction(wide.row)).toBe("row");
  const gap = parseFloat(getComputedStyle(wide.row).columnGap);
  const needed = FIELD_BASIS + gap + 2 * BUTTON + gap;
  // The row's content box is the room; the rest of the card's width is the
  // padding, the gutter and the card's own border.
  const chrome = 900 - parseFloat(getComputedStyle(wide.row).width);
  wide.unmount();

  const fits = mount(Math.ceil(needed + chrome + SPARE));
  await expect.poll(() => direction(fits.row)).toBe("row");
  fits.unmount();

  const short = mount(Math.floor(needed + chrome - SPARE));
  await expect.poll(() => direction(short.row)).toBe("column-reverse");
  short.unmount();
});
