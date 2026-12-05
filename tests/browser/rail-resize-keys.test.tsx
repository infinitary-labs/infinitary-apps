import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { RailResizeHandle } from "../../src/renderer/src/plugins/RailResizeHandle";
import { railStore } from "../../src/renderer/src/plugins/railStore";

// Intent: the captain's scope, "keyboard access" to a rail's width, and the
// review finding that a key step started from the width drawn so far. The
// rail eases to a new width, so a second press during the ease must step from
// the width the first press set. Here the observed width is held at 320 px, as
// it reads for the whole of an ease, and the handle's own keyboard handler runs.

test("two ArrowRight presses on the left rail's handle add up while the drawn width stays stale", async () => {
  await page.viewport(1400, 800);
  const observers: ResizeObserverCallback[] = [];
  const Real = window.ResizeObserver;
  window.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      observers.push(callback);
    }
    observe() {
      for (const callback of observers) callback([], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  railStore.reset();
  const rail = document.createElement("div");
  rail.setAttribute("data-rail", "left");
  rail.style.cssText = "position:relative;width:320px;height:200px";
  document.body.append(rail);
  const root = createRoot(rail);
  root.render(<RailResizeHandle side="left" />);
  try {
    await expect.poll(() => rail.querySelector('[role="separator"]')).not.toBeNull();
    const edge = rail.querySelector<HTMLElement>('[role="separator"]');
    if (!edge) throw new Error("no handle");
    edge.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(railStore.railWidth("left")).toBe(336);
    // The rail is still drawn at 320 px: the ease has not moved it.
    expect(rail.getBoundingClientRect().width).toBe(320);
    await userEvent.keyboard("{ArrowRight}");
    expect(railStore.railWidth("left")).toBe(352);
  } finally {
    root.unmount();
    rail.remove();
    railStore.reset();
    window.ResizeObserver = Real;
  }
});
