import { describe, expect, it } from "vitest";
import { anchoredScrollTop, isMaximized, opensMaximizedNow, readingAnchor } from "./cardMaximize";

describe("which card is maximized", () => {
  const at = { entryId: "card-a", focusRequest: 3 };

  it("is the entry maximized, while it is shown", () => {
    expect(isMaximized(at, "card-a", 3)).toBe(true);
    expect(isMaximized(null, "card-a", 3)).toBe(false);
  });

  it("belongs to its own entry: another entry shown starts a visit of its own", () => {
    expect(isMaximized(at, "card-b", 3)).toBe(false);
    expect(isMaximized(at, undefined, 3)).toBe(false);
  });

  it("ends when the main message is asked for", () => {
    expect(isMaximized(at, "card-a", 4)).toBe(false);
  });
});

describe("the size an entry opens at", () => {
  it("is the size the pager carried, for the entry it brought, whatever the default says", () => {
    expect(opensMaximizedNow({ to: "card-b", maximized: true }, "card-b", false)).toBe(true);
    expect(opensMaximizedNow({ to: "card-b", maximized: false }, "card-b", true)).toBe(false);
  });

  it("is the saved default for any other entry, or with nothing carried", () => {
    expect(opensMaximizedNow({ to: "card-b", maximized: true }, "card-c", false)).toBe(false);
    expect(opensMaximizedNow({ to: "card-b", maximized: false }, "card-c", true)).toBe(true);
    expect(opensMaximizedNow(null, "card-b", true)).toBe(true);
    expect(opensMaximizedNow(null, "card-b", false)).toBe(false);
  });
});

describe("the reading place across a change of width", () => {
  it("keeps the top of what was in sight at the same share of the body", () => {
    const anchor = readingAnchor({ top: 600, height: 400, scrollHeight: 2400 });
    expect(anchor).toEqual({ at: "fraction", fraction: 0.25 });
    // Wider, the body is shorter: the same share of it is in sight.
    expect(anchoredScrollTop(anchor, { height: 700, scrollHeight: 1600 })).toBe(400);
  });

  it("stays at the start, and at the end, of a body read to either", () => {
    const start = readingAnchor({ top: 0, height: 400, scrollHeight: 2400 });
    expect(anchoredScrollTop(start, { height: 700, scrollHeight: 1600 })).toBe(0);
    const end = readingAnchor({ top: 2000, height: 400, scrollHeight: 2400 });
    expect(end).toEqual({ at: "end" });
    expect(anchoredScrollTop(end, { height: 700, scrollHeight: 1600 })).toBe(900);
  });

  it("never goes past the end of a body that became shorter than its share", () => {
    const anchor = readingAnchor({ top: 1500, height: 400, scrollHeight: 2400 });
    expect(anchoredScrollTop(anchor, { height: 700, scrollHeight: 1000 })).toBe(300);
  });
});
