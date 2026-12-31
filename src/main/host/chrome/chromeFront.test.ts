import { expect, it } from "vitest";
import { createFrontWatch } from "./chromeFront";

const EDITOR = 501;
const FIRST = 4093;
const SECOND = 4094;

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
