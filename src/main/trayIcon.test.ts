import { describe, expect, it, vi } from "vitest";

/**
 * The captain's ask: the notch's menu bar item shows how many decisions and
 * notes wait, and is there only while something waits. Electron and the
 * build-time icon asset are stood in; the item's own calls are what is read.
 */

const trays: {
  title: string;
  tip: string;
  destroyed: boolean;
  clicks: (() => void)[];
}[] = [];

vi.mock("electron", () => ({
  app: { quit: () => {} },
  Menu: { buildFromTemplate: () => ({}) },
  nativeImage: { createEmpty: () => ({}), createFromPath: () => ({}) },
  Tray: class {
    state = { title: "", tip: "", destroyed: false, clicks: [] as (() => void)[] };
    constructor() {
      trays.push(this.state);
    }
    on(_event: string, run: () => void) {
      this.state.clicks.push(run);
    }
    setTitle(title: string) {
      this.state.title = title;
    }
    setToolTip(tip: string) {
      this.state.tip = tip;
    }
    destroy() {
      this.state.destroyed = true;
    }
  },
}));
vi.mock("./assets/trayIcon.png?asset", () => ({ default: "icon.png" }));

const { showWaitingItem } = await import("./trayIcon");

describe("showWaitingItem", () => {
  it("titles the item with decisions then notes, updates it, and removes it when nothing waits", () => {
    const open = vi.fn();
    showWaitingItem({ attention: 0, decisions: 3, notes: 2 }, open);
    expect(trays).toHaveLength(1);
    expect(trays[0]?.title).toBe("◆ 3  ✎ 2");
    expect(trays[0]?.tip).toBe("Decisions waiting: 3\nNotes waiting: 2");

    showWaitingItem({ attention: 0, decisions: 1, notes: 0 }, open);
    expect(trays).toHaveLength(1);
    expect(trays[0]?.title).toBe("◆ 1  ✎ 0");

    trays[0]?.clicks[0]?.();
    expect(open).toHaveBeenCalledOnce();

    showWaitingItem({ attention: 0, decisions: 0, notes: 0 }, open);
    expect(trays[0]?.destroyed).toBe(true);

    showWaitingItem({ attention: 0, decisions: 0, notes: 4 }, open);
    expect(trays).toHaveLength(2);
    expect(trays[1]?.title).toBe("◆ 0  ✎ 4");
    showWaitingItem({ decisions: 0, notes: 0, attention: 1 }, open);
    expect(trays[1]?.title).toBe("●");
    expect(trays[1]?.tip).toContain("Attention: 1");
  });
});
