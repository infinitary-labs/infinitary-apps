import { afterEach, describe, expect, it, vi } from "vitest";
import { randomId } from "./randomId";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => vi.unstubAllGlobals());

describe("randomId", () => {
  it("uses randomUUID where the page is a secure context", () => {
    vi.stubGlobal("crypto", { randomUUID: () => "11111111-2222-4333-8444-555555555555" });
    expect(randomId()).toBe("11111111-2222-4333-8444-555555555555");
  });

  it("still gives a v4 UUID where randomUUID is not defined", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => crypto_fill(a) });
    const ids = new Set(Array.from({ length: 50 }, randomId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(V4);
  });

  it("falls back again where there is no Web Crypto at all", () => {
    vi.stubGlobal("crypto", undefined);
    expect(randomId()).toMatch(V4);
  });
});

function crypto_fill(bytes: Uint8Array): Uint8Array {
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}
