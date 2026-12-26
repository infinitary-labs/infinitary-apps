import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { bodyDrawn, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Side rail edges under a card (design skill Panel.prompt.md "Rail width"). A
 * bug: a card reaching over a rail of collapsed headers lost the presses on the
 * strip where that rail's edge stands, so words dragged across there selected
 * nothing and resized the rail. Another: the right rail's edge, which stands
 * apart from its rail in the page, must not ease where the rail does not.
 */

const TITLE = "What each model costs per turn";
const NOTE = {
  title: TITLE,
  body: "<p>The large model costs thirty times the small one per turn.</p>",
  width: "wide" as const,
};

const one = <T extends Element>(selector: string) => document.querySelector<T>(selector);

test("a card reaching over a rail keeps the presses where that rail's edge stands", async () => {
  const bridge = fakeBridge(subscribed(await seededHome({ notes: [NOTE] })));
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:settings:layout:set", (layout) => layout);
  bridge.answer("inf:frames:alive", { ok: true });
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  const panel = () => one(`[data-side-panel="activity"]`);
  await expect.poll(panel).not.toBeNull();

  // The one docked panel, a collapsed header, on each rail in turn.
  for (const side of ["left", "right"] as const) {
    if (side === "right") {
      one<HTMLElement>(`[data-side-panel="activity"] [aria-expanded]`)?.focus();
      await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
      await expect
        .poll(() => panel()?.closest("[data-rail]")?.getAttribute("data-rail"))
        .toBe(side);
    }
    expect(panel()?.hasAttribute("data-side-panel-collapsed")).toBe(true);
    await stageAtRest();
    const edge = () => one<HTMLElement>(`[data-rail-edge="${side}"]`) as HTMLElement;
    await expect.poll(() => edge().checkVisibility({ visibilityProperty: true })).toBe(true);
    const strip = edge().getBoundingClientRect();
    const card = (one("[data-card-layer]") as HTMLElement).getBoundingClientRect();
    const x = strip.x + strip.width / 2;
    // The case under test: this card reaches over this rail's edge.
    expect(card.left < x && x < card.right).toBe(true);
    const at = (y: number) => document.elementFromPoint(x, y);
    expect(at(card.y + card.height / 2)?.closest("[data-card-layer]")).not.toBeNull();
    // Below the card and its pager the edge is still there to press.
    const pager = (one("[data-card-pager-lane]") as HTMLElement).getBoundingClientRect();
    expect(at(pager.bottom + 8)).toBe(edge());
  }

  // With a card up the rails take a new width at once, and the right edge with them.
  document.documentElement.style.setProperty("--dur-med", "100s");
  const edge = one<HTMLElement>('[data-rail-edge="right"]') as HTMLElement;
  const rail = one<HTMLElement>('[data-rail="right"]') as HTMLElement;
  edge.focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(() => rail.getBoundingClientRect().width).toBeCloseTo(304, 0);
  expect(edge.getBoundingClientRect().x).toBeCloseTo(rail.getBoundingClientRect().x, 0);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
