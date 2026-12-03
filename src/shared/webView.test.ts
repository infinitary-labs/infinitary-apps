import { describe, expect, it } from "vitest";
import { webViewReplyFrame, webViewRequestFrame } from "./webView";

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
