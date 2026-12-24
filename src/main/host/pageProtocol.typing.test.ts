import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ProtocolPage, protocolCommands, protocolState } from "./pageProtocol";

/**
 * Typing at a field's cursor (docs/task-browser.md, "Typing at the cursor";
 * issue #2335, part 1): the key events sent for each character, and what ends
 * the typing early. The engine is a stand-in that writes down each key and
 * answers whether the field still takes one; what a real page does with the
 * keys, the focus and a password field is the journey's
 * (tests/e2e/task-browser-actions.spec.ts).
 */

/** A page with one field, numbered 7, which `takesKeys` says still has the cursor before each key. */
function field(takesKeys: () => boolean | Error) {
  const keys: Record<string, unknown>[] = [];
  const page = {
    alive: () => true,
    sendTo: async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "Input.dispatchKeyEvent") keys.push(params);
      if (method === "DOM.resolveNode") return { object: { objectId: "field" } };
      if (method !== "Runtime.callFunctionOn") return {};
      const asked = String(params.functionDeclaration);
      if (!asked.includes("activeElement")) return { result: { value: false } };
      const value = takesKeys();
      if (value instanceof Error) throw value;
      return { result: { value } };
    },
  } as unknown as ProtocolPage;
  const state = protocolState(page, { width: 1280, height: 800 });
  return { keys, type: protocolCommands(page, state).typeKeys };
}

describe("typing at a field's cursor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("presses and lets go of the key each character is on, in order", async () => {
    const { keys, type } = field(() => true);
    expect(await type(7, "@a.É", 1_000)).toEqual({ typed: 4 });
    const at = { key: "@", code: "Digit2", windowsVirtualKeyCode: 50, modifiers: 8 };
    const a = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65 };
    const dot = { key: ".", code: "Period", windowsVirtualKeyCode: 190 };
    const accented = { key: "É", code: "", windowsVirtualKeyCode: 0 };
    expect(keys).toEqual([
      { ...at, type: "keyDown", text: "@" },
      { ...at, type: "keyUp" },
      { ...a, type: "keyDown", text: "a" },
      { ...a, type: "keyUp" },
      { ...dot, type: "keyDown", text: "." },
      { ...dot, type: "keyUp" },
      { ...accented, type: "keyDown", text: "É" },
      { ...accented, type: "keyUp" },
    ]);
  });

  it.for([
    ["lost the cursor", false],
    ["went with its page", new Error("Cannot find context with specified id")],
  ] as const)("sends no key once the field %s", async ([, after]) => {
    let asked = 0;
    const { keys, type } = field(() => {
      asked += 1;
      return asked <= 2 ? true : after;
    });
    expect(await type(7, "ab c", 1_000)).toEqual({ typed: 2, stopped: "focus" });
    expect(keys.map((key) => key.key)).toEqual(["a", "a", "b", "b"]);
  });

  it("sends no key past its time", async () => {
    const { keys, type } = field(() => {
      vi.advanceTimersByTime(400);
      return true;
    });
    expect(await type(7, "abcdef", 1_000)).toEqual({ typed: 3, stopped: "time" });
    expect(keys).toHaveLength(6);
  });
});
