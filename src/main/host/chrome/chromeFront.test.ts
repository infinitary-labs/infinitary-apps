import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFrontWatch, SLIDE_ENDS_MS } from "./chromeFront";

const EDITOR = 501;
const FIRST = 4093;
const SECOND = 4094;
const NOTES = 502;

/** A stand-in for macOS: which app is in front, told to whoever listens. */
function mac(start: number) {
  const heard = new Set<() => void>();
  const state = { front: start, heard };
  const bring = (pid: number) => {
    if (state.front === pid) return;
    state.front = pid;
    for (const each of [...heard]) each();
  };
  const watch = createFrontWatch({
    pid: () => state.front,
    bring,
    onChange: (each) => {
      heard.add(each);
      return () => heard.delete(each);
    },
  });
  return { state, bring, watch };
}

it("gives the front back to another task browser's window the captain is in", () => {
  const { state, bring, watch } = mac(EDITOR);
  watch(FIRST, () => false);
  watch(SECOND, () => true);
  bring(FIRST);
  bring(SECOND);
  expect(state.front).toBe(FIRST);
});

it("goes on watching one browser once another has ended, and hears nothing after the last", () => {
  const { state, bring, watch } = mac(EDITOR);
  const first = watch(FIRST, () => true);
  const second = watch(SECOND, () => true);
  first.stop();
  bring(SECOND);
  expect(state.front).toBe(EDITOR);
  second.stop();
  expect(state.heard.size).toBe(0);
});

// Intent: the app the person types in stays theirs, also in full screen, where
// it has a Space of its own (docs/task-browser.md, "The person's own browser on
// a Mac").
describe("over an app in full screen", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** How soon after a slide's end macOS still takes the editor for one that is on screen (seen in a virtual Mac). */
  const STILL_THERE_MS = 25;
  /** When the slide ends after Chrome took the front: 361 to 452 ms were seen. */
  const SLIDES = [260, 300, 361, 400, 452, 600, 900];
  /** How late an ask for the front is met: in the app's own process, or by another that asks. */
  const MET = [0, 15, 30, 100];

  /** The editor's Space and the desktop's, which a page's window opens in. */
  function spaces(metAfter: number) {
    const heard = new Set<() => void>();
    const state = { front: EDITOR, shown: "editor's", slidAt: Number.NEGATIVE_INFINITY, asks: 0 };
    const front = (pid: number) => {
      if (state.front === pid) return;
      state.front = pid;
      if (pid === EDITOR && Date.now() - state.slidAt > STILL_THERE_MS) state.shown = "editor's";
      for (const each of [...heard]) each();
    };
    const watch = createFrontWatch({
      pid: () => state.front,
      bring: (pid) => {
        state.asks += 1;
        setTimeout(() => front(pid), metAfter);
      },
      onChange: (each) => {
        heard.add(each);
        return () => heard.delete(each);
      },
    });
    const slideEnds = () => {
      state.shown = "desktop";
      state.slidAt = Date.now();
      front(FIRST);
    };
    return { state, front, watch, slideEnds };
  }

  it("brings the person back to it however long macOS slides, for one page after another", () => {
    const left: unknown[] = [];
    let tried = 0;
    for (const metAfter of MET)
      for (const again of [undefined, 6, 78])
        for (const first of SLIDES)
          for (const second of SLIDES)
            for (const gap of [0, 100, 300, 1_000]) {
              const { state, front, watch, slideEnds } = spaces(metAfter);
              const watching = watch(FIRST, () => true);
              for (const slide of [first, second]) {
                front(FIRST);
                if (again !== undefined) setTimeout(() => front(FIRST), again);
                vi.advanceTimersByTime(slide);
                slideEnds();
                vi.advanceTimersByTime(SLIDE_ENDS_MS + metAfter + gap);
                tried += 1;
                if (state.front !== EDITOR || state.shown !== "editor's")
                  left.push({ metAfter, again, first, second, gap, ...state });
              }
              watching.stop();
            }
    expect(left.slice(0, 3)).toEqual([]);
    expect(tried).toBe(MET.length * 3 * SLIDES.length ** 2 * 4 * 2);
  });

  it("gives the front back at once where nothing slides, and leaves another app there alone", () => {
    const { state, front, watch, slideEnds } = spaces(0);
    watch(FIRST, () => true);
    for (const later of [0, 6, 78, 5_000]) {
      vi.advanceTimersByTime(later);
      front(FIRST);
      vi.advanceTimersByTime(0);
      expect(state.front).toBe(EDITOR);
    }
    vi.advanceTimersByTime(400);
    slideEnds();
    const asked = state.asks;
    front(NOTES);
    vi.advanceTimersByTime(1_000);
    expect(state).toMatchObject({ front: NOTES, asks: asked });
  });
});
