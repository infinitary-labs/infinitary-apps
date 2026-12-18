import { expect, test } from "vitest";
import { type NotchReadout, notchOverlayPage } from "../../src/main/notchOverlayPage";
import { notchReadout } from "../../src/main/notchReadout";

// The waiting indicator keeps one useful detail on hover, with Attention before the oldest card.
for (const layout of ["notch", "monitor"] as const) {
  test(`the ${layout} shows one detail and withdraws empty counts`, async () => {
    const frame = document.createElement("iframe");
    frame.width = layout === "notch" ? "328" : "288";
    frame.height = layout === "notch" ? "72" : "66";
    const loaded = new Promise((resolve) =>
      frame.addEventListener("load", resolve, { once: true }),
    );
    frame.srcdoc = notchOverlayPage(layout);
    document.body.replaceChildren(frame);
    try {
      await loaded;
      const panel = frame.contentWindow as Window & {
        setCounts(data: NotchReadout): void | Promise<void>;
      };
      const doc = panel.document;
      const byId = (id: string) => doc.getElementById(id) as HTMLElement;
      const now = Date.now();
      const update = (decisions: number, notes: number, attention = 0, preview = false) =>
        panel.setCounts(
          notchReadout(
            {
              decisions,
              notes,
              attention,
              ...(decisions ? { oldestDecision: now - 18 * 60_000 } : {}),
              ...(notes ? { oldestNote: now - 6 * 60_000 } : {}),
            },
            now,
            preview,
          ),
        );
      const left = byId("d"),
        right = byId("n");
      const hover = (target: HTMLElement, over = true) =>
        target.dispatchEvent(new MouseEvent(over ? "mouseenter" : "mouseleave"));
      const detail = () =>
        byId("detail").checkVisibility({ visibilityProperty: true })
          ? [byId("label").textContent, byId("value").textContent]
          : null;
      // The width preview includes zero counts, but there is no oldest card to describe.
      await update(0, 0, 0, true);
      expect([left.textContent, right.textContent]).toEqual(["0", "0"]);
      hover(left);
      expect(detail()).toBeNull();
      hover(left, false);
      await update(3, 2);
      expect(left.textContent).toBe("3");
      expect(right.textContent).toBe("2");
      expect(detail()).toBeNull();
      hover(left);
      await expect.poll(detail).toEqual(["Oldest decision", "18m"]);
      hover(left, false);
      await expect.poll(detail).toBeNull();
      await update(3, 2, 1);
      expect(byId("dot").hidden).toBe(false);
      expect(left.textContent).toBe("3");
      hover(right);
      await expect.poll(detail).toEqual(["Attention", "1"]);
      await update(0, 2);
      expect(left.matches(":disabled")).toBe(true);
      expect(detail()).toEqual(["Oldest note", "6m"]);
      await update(0, 0, 1);
      expect(left.textContent).toBe("");
      expect(byId("dot").hidden).toBe(false);
      expect(right.matches(":disabled")).toBe(true);
      await expect.poll(detail).toBeNull();
      await update(0, 0);
      expect(left.matches(":disabled")).toBe(true);
    } finally {
      frame.remove();
    }
  });
}
