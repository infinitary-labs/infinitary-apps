import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { RailResizeHandle } from "../../src/renderer/src/plugins/RailResizeHandle";

// Intent: a review finding of the rail resize, aria-valuemax, the widest the
// window allows, follows a window resize even when the rail's own width does not change.

test("the handle's aria-valuemax follows the window while the rail keeps its width", async () => {
  await page.viewport(1400, 800);
  const rail = document.createElement("div");
  rail.setAttribute("data-rail", "left");
  rail.style.cssText = "position:relative;width:320px;height:200px";
  document.body.append(rail);
  const root = createRoot(rail);
  root.render(<RailResizeHandle side="left" />);
  try {
    const max = () => rail.querySelector('[role="separator"]')?.getAttribute("aria-valuemax");
    // (1400 - 360) / 2, then (1100 - 360) / 2.
    await expect.poll(max).toBe("520");
    await page.viewport(1100, 800);
    await expect.poll(max).toBe("370");
  } finally {
    root.unmount();
    rail.remove();
  }
});
