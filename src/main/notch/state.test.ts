import { describe, expect, it } from "vitest";
import { type GlanceFacts, glanceShows, PopQueue } from "./state";

const base: GlanceFacts = {
  on: true,
  working: 2,
  waiting: 1,
  appInFront: false,
  displayCovered: false,
  locked: false,
};

describe("which state the glance shows (docs/glance.md, 'What shows'; INF plan point 7)", () => {
  it("shows when either count is above zero", () => {
    expect(glanceShows(base)).toBe(true);
    expect(glanceShows({ ...base, working: 0 })).toBe(true);
    expect(glanceShows({ ...base, waiting: 0 })).toBe(true);
  });

  it("hides when both counts are zero", () => {
    expect(glanceShows({ ...base, working: 0, waiting: 0 })).toBe(false);
  });

  it("hides when its switch is off, a window of the app is in front, the display is covered or the screen is locked", () => {
    expect(glanceShows({ ...base, on: false })).toBe(false);
    expect(glanceShows({ ...base, appInFront: true })).toBe(false);
    expect(glanceShows({ ...base, displayCovered: true })).toBe(false);
    expect(glanceShows({ ...base, locked: true })).toBe(false);
  });
});

describe("the pops a display owes (INF plan point 6)", () => {
  const pop = (n: number) => ({
    seq: n,
    cardId: `card-${n}`,
    title: `Ask ${n}`,
    body: `Name ${n}`,
  });

  it("shows the first at once, counts the ones that arrive meanwhile, and shows them in order", () => {
    const queue = new PopQueue();
    queue.add(pop(1));
    queue.add(pop(2));
    queue.add(pop(3));
    expect(queue.current()).toEqual({ pop: pop(1), more: 2 });
    queue.finish();
    expect(queue.current()).toEqual({ pop: pop(2), more: 1 });
    queue.finish();
    queue.finish();
    expect(queue.current()).toBeUndefined();
  });

  it("hands back every pop it drops, the shown one and the waiting ones", () => {
    const queue = new PopQueue();
    queue.add(pop(1));
    queue.add(pop(2));
    expect(queue.clear()).toEqual([pop(1), pop(2)]);
    expect(queue.clear()).toEqual([]);
  });

  it("shows nothing and owes nothing after clear", () => {
    const queue = new PopQueue();
    queue.add(pop(1));
    queue.add(pop(2));
    queue.clear();
    expect(queue.current()).toBeUndefined();
    queue.add(pop(3));
    expect(queue.current()).toEqual({ pop: pop(3), more: 0 });
  });
});
