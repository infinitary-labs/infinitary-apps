import { describe, expect, it } from "vitest";
import { redactLogText, webViewReplyFrame, webViewRequestFrame } from "./webView";

describe("the web view's frames", () => {
  it("reads every frame the Mac sends a page", () => {
    expect(webViewReplyFrame.parse({ kind: "welcome" })).toEqual({ kind: "welcome" });
    expect(webViewReplyFrame.parse({ kind: "answer", id: 1, ok: true, value: 2 }).kind).toBe(
      "answer",
    );
    expect(webViewReplyFrame.parse({ kind: "answer", id: 1, ok: false, error: "no" }).kind).toBe(
      "answer",
    );
    expect(webViewReplyFrame.parse({ kind: "push", channel: "inf:x", payload: null }).kind).toBe(
      "push",
    );
  });
  it("refuses a frame that is neither", () => {
    expect(webViewReplyFrame.safeParse({ kind: "answer", id: 1 }).success).toBe(false);
    expect(webViewRequestFrame.safeParse({ kind: "hello" }).success).toBe(false);
    expect(
      webViewRequestFrame.safeParse({ kind: "invoke", id: -1, channel: "c", args: [] }).success,
    ).toBe(false);
  });
});

describe("the lines a page reports", () => {
  it("reads a log frame and a logs-wanted frame, and bounds them", () => {
    const ok = { kind: "log", page: "p", entries: [{ seq: 1, at: 2, level: "error", text: "x" }] };
    expect(webViewRequestFrame.safeParse(ok).success).toBe(true);
    expect(webViewRequestFrame.safeParse({ ...ok, entries: [] }).success).toBe(false);
    expect(
      webViewRequestFrame.safeParse({ ...ok, entries: Array(21).fill(ok.entries[0]) }).success,
    ).toBe(false);
    expect(webViewReplyFrame.parse({ kind: "logs-wanted" }).kind).toBe("logs-wanted");
  });
  it("redacts the token and anything shaped like one", () => {
    const text = redactLogText(
      "at #token=abc123 and apiKey: sk-1234567890abcdefghij, Authorization: Bearer q1w2e3r4t5y6 own-token-1234 " +
        "z".repeat(40),
      "own-token-1234",
    );
    expect(text).not.toMatch(/abc123|sk-1234|q1w2e3r4|own-token-1234|zzzzzzzz/);
    expect(redactLogText("TypeError: x is not a function")).toBe("TypeError: x is not a function");
  });
});
