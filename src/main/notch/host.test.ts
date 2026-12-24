import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Intent: the glance counts and lists the first mate the window shows now (docs/glance.md, "What it
// counts"): a read begun for the first mate shown before a switch is never drawn after it.
const updated = vi.hoisted(() => ({ counts: [] as string[], dispose: vi.fn() }));
vi.mock("./glance", () => ({
  NotchGlance: class {
    setOn() {}
    update(value: { working: number }) {
      updated.counts.push(String(value.working));
    }
    forget() {
      updated.counts.push("forgot");
    }
    pop() {
      return false;
    }
    dispose() {}
  },
}));
vi.mock("@core/phoneGlance", () => ({
  glanceOf: (board: { seq: number }) => ({ working: board.seq }),
}));

import { GlanceHost } from "./host";

/** A board naming the first mate it is from by its counter, which the stand-in count reads. */
const board = (seq: number) => ({ seq, at: 1, projects: [], tasks: [], links: [] });
const folders: string[] = [];

function host(read: () => ReturnType<ConstructorParameters<typeof GlanceHost>[0]["read"]>) {
  const folder = mkdtempSync(join(tmpdir(), "glance-host-"));
  folders.push(folder);
  const file = join(folder, "glance.json");
  const made = new GlanceHost({
    file,
    absent: false,
    read,
    env: {} as never,
    changed: () => {},
  });
  made.set({ on: true });
  return made;
}

const later = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

afterEach(() => {
  updated.counts = [];
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the glance draws what the first mate now shown has", () => {
  it("drops a read that began before the window switched first mate, and reads again", async () => {
    const reads: ((value: { board: unknown; cards: unknown; home: string }) => void)[] = [];
    const made = host(
      () =>
        new Promise((resolve) => {
          reads.push(resolve);
        }),
    );
    await later();
    expect(reads).toHaveLength(1);
    made.homeChanged();
    // The old home's rows go at once, before any read of the new one is answered.
    expect(updated.counts).toEqual(["forgot"]);
    // The old home's answer arrives after the switch: it is not drawn.
    reads[0]?.({ board: board(5), cards: [], home: "old" });
    await later();
    expect(updated.counts).toEqual(["forgot"]);
    expect(reads).toHaveLength(2);
    reads[1]?.({ board: board(1), cards: [], home: "new" });
    await later();
    expect(updated.counts).toEqual(["forgot", "1"]);
  });

  it("drops a read whose board and cards came from two first mates, and reads again", async () => {
    let calls = 0;
    const made = host(async () => {
      calls += 1;
      // The switch fell between the board's answer and the cards': no one home is named.
      return calls === 1
        ? { board: board(4), cards: [], home: null }
        : { board: board(2), cards: [], home: "kept" };
    });
    await later();
    await later();
    expect(updated.counts).toEqual(["2"]);
    expect(calls).toBe(2);
    made.dispose();
  });
});
