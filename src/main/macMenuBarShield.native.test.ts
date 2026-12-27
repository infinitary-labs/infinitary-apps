import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A native key that cannot be made must not be used or released, and what was acquired is
// released exactly once (docs/glance.md, "Hidden"; INA-30's review of the Mac window list).
const native = vi.hoisted(() => {
  const state = { made: 0, released: [] as unknown[], failOn: 2 };
  const LIST = "the-list";
  const fns: Record<string, unknown> = {
    CGWindowListCopyWindowInfo: () => LIST,
    CFArrayGetCount: () => 0,
    CFArrayGetValueAtIndex: () => null,
    CFDictionaryGetValue: () => null,
    CFStringCreateWithCString: () => {
      state.made += 1;
      return state.made === state.failOn ? null : `key-${state.made}`;
    },
    CFNumberGetValue: () => false,
    CFStringGetCString: () => false,
    CGRectMakeWithDictionaryRepresentation: () => false,
    CFRelease: (value: unknown) => {
      state.released.push(value);
    },
  };
  const lib = { func: (signature: string) => fns[/(\w+)\(/.exec(signature)?.[1] ?? ""] };
  return { state, lib, LIST };
});
vi.mock("koffi", () => ({ default: { load: () => native.lib, struct: () => ({}) } }));

describe("a native key that cannot be made while the window list is read", () => {
  beforeEach(() => {
    native.state.made = 0;
    native.state.released = [];
    vi.stubGlobal("process", { ...process, platform: "darwin" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives no list and releases the acquired key and the list once each", async () => {
    const { listWindows } = await import("./macMenuBarShield");
    expect(listWindows()).toBeNull();
    expect(native.state.released.sort()).toEqual([native.LIST, "key-1"].sort());
  });
});
