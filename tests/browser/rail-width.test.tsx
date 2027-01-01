import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openWindow } from "./window";

/**
 * Side rail width (design skill Panel.prompt.md "Rail width"). Issues #495
 * and #913 ask to drag a side rail wider or narrower and to have the size
 * remembered: each rail's inner edge drags or takes arrow keys, from
 * 300 px to half of the window less 592 px, the width is saved as a share of
 * the window, and a double click or Enter takes it back to a fifth. The range
 * math is `railWidth.test.ts`'s. A bug: the right rail's edge, which stands
 * apart from its rail in the page, jumped to a new width ahead of the easing
 * rail.
 */

const one = <T extends Element>(selector: string) => document.querySelector<T>(selector);
const rail = (side: "left" | "right") => one<HTMLElement>(`[data-rail="${side}"]`) as HTMLElement;
const edge = () => one<HTMLElement>('[data-rail-edge="left"]') as HTMLElement;
const rightEdge = () => one<HTMLElement>('[data-rail-edge="right"]') as HTMLElement;
/** How far the right edge stands from the right rail's inner edge. */
const rightEdgeGap = () =>
  rightEdge().getBoundingClientRect().x - rail("right").getBoundingClientRect().x;

async function expectRailWidth(width: number): Promise<void> {
  await expect.poll(() => rail("left").getBoundingClientRect().width).toBeCloseTo(width, 0);
}

async function expectRightRailWidth(width: number): Promise<void> {
  await expect.poll(() => rail("right").getBoundingClientRect().width).toBeCloseTo(width, 0);
}

/** Drags the left rail's edge to `dx` px right of where it stands. */
async function dragEdge(dx: number): Promise<void> {
  const from = edge().getBoundingClientRect();
  const at = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await userEvent.dragAndDrop(edge(), document.body, {
    sourcePosition: { x: from.width / 2, y: from.height / 2 },
    targetPosition: { x: at.x + dx, y: at.y },
    steps: 8,
  });
}

test("a rail's edge sets that rail's width, which follows the window until reset", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  // The core keeps the layout the window sends.
  bridge.answer("inf:settings:layout:set", (layout) => layout);
  bridge.answer("inf:frames:alive", { ok: true });
  const saved = () => bridge.requests("inf:settings:layout:set").at(-1)?.[0].railWidths;
  const writes = () => bridge.requests("inf:settings:layout:set").length;
  await page.viewport(1920, 1080);
  await openWindow(bridge);
  await expect.poll(() => edge()?.checkVisibility({ visibilityProperty: true })).toBe(true);
  await expectRailWidth(384);

  await dragEdge(100);
  await expectRailWidth(484);
  expect(saved()?.left).toBeCloseTo(484 / 1920, 3);
  expect(saved()).not.toHaveProperty("right");
  expect(writes()).toBe(1);
  expect(edge().getAttribute("aria-valuenow")).toBe("484");

  // The same share of a smaller window.
  await page.viewport(1440, 900);
  await expectRailWidth(363);
  await page.viewport(1920, 1080);
  await expectRailWidth(484);

  edge().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expectRailWidth(500);
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await expectRailWidth(468);
  await userEvent.keyboard("{End}");
  await expectRailWidth(664);
  await userEvent.keyboard("{Home}");
  await expectRailWidth(300);
  await userEvent.keyboard("{Enter}");
  await expectRailWidth(384);
  expect(saved()).toEqual({});

  await dragEdge(-200);
  await expectRailWidth(300);
  await userEvent.dblClick(edge());
  await expectRailWidth(384);
  expect(saved()).toEqual({});

  // A window too narrow to widen a rail: a key saves nothing over a wider saved share.
  edge().focus();
  await userEvent.keyboard("{End}");
  await expectRailWidth(664);
  await page.viewport(1100, 800);
  await expectRailWidth(300);
  const before = writes();
  edge().focus();
  await userEvent.keyboard("{ArrowRight}{Home}{End}");
  expect(writes()).toBe(before);
  await page.viewport(1920, 1080);
  await expectRailWidth(664);

  // The window shrinks under a held drag: the release saves a width the smaller window draws.
  edge().focus();
  await userEvent.keyboard("{Enter}");
  await expectRailWidth(384);
  await userEvent.hover(edge());
  const pointer = (type: string, clientX: number) =>
    edge().dispatchEvent(
      new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
    );
  pointer("pointerdown", 384);
  pointer("pointermove", 884);
  await expectRailWidth(664);
  await page.viewport(1000, 800);
  await expect.poll(() => edge().getAttribute("aria-valuemax")).toBe("300");
  pointer("pointerup", 884);
  await expect.poll(() => saved()?.left).toBeCloseTo(300 / 1000, 3);

  // The right edge travels with its rail: partway through a key's easing, and under the hand.
  await page.viewport(1920, 1080);
  one<HTMLElement>('[data-side-panel="activity"] [aria-expanded]')?.focus();
  await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
  await expect.poll(() => rightEdge().checkVisibility({ visibilityProperty: true })).toBe(true);
  await expect.poll(() => rail("right").getBoundingClientRect().width).toBeCloseTo(384, 0);
  // Long enough that the width is read while it still eases.
  document.documentElement.style.setProperty("--dur-med", "100s");
  rightEdge().focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(() => rail("right").getAnimations().length).toBeGreaterThan(0);
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = 10_000;
  }
  const midway = rail("right").getBoundingClientRect().width;
  expect(midway).toBeGreaterThan(385);
  expect(midway).toBeLessThan(399);
  expect(rightEdgeGap()).toBeCloseTo(0, 0);
  for (const animation of rail("right").getAnimations()) animation.finish();
  await expectRightRailWidth(400);
  await userEvent.hover(rightEdge());
  const x = rightEdge().getBoundingClientRect().x;
  const drag = (type: string, clientX: number) =>
    rightEdge().dispatchEvent(
      new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
    );
  drag("pointerdown", x);
  drag("pointermove", x - 100);
  await expectRightRailWidth(500);
  expect(rightEdgeGap()).toBeCloseTo(0, 0);
  drag("pointerup", x - 100);
  await expect.poll(() => saved()?.right).toBeCloseTo(500 / 1920, 3);

  // A rail that shows no panel takes a drop anywhere in its own width: 450 px from the window's
  // edge is inside 500 and outside the usual 384.
  one<HTMLElement>('[data-side-panel="activity"] [aria-expanded]')?.focus();
  await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  // With no tasks, the Tasks panel takes itself off the rail and stays in the page, hidden.
  await expect
    .poll(() => rail("right").querySelector("[data-side-panel]:not([hidden])"))
    .toBeNull();
  // An empty rail has no edge to drag or reach by key, and gets it back with a panel.
  await expect.poll(() => rightEdge().checkVisibility()).toBe(false);
  const header = one<HTMLElement>('[data-side-panel="activity"] header') as HTMLElement;
  const held = header.getBoundingClientRect();
  const carry = (type: string, clientX: number) =>
    header.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX,
        clientY: held.y + 4,
      }),
    );
  carry("pointerdown", held.x + 4);
  carry("pointermove", 1920 - 450);
  carry("pointerup", 1920 - 450);
  await expect
    .poll(() => rail("right").querySelector('[data-side-panel="activity"]'))
    .not.toBeNull();
  await expect.poll(() => rightEdge().checkVisibility()).toBe(true);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
