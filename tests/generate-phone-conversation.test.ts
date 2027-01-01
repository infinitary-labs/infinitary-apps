import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stableConversationFixture } from "../scripts/conversation-fixture.ts";

// Intent: the Windows check:quick follow-up - generate-phone-conversation missed the
// JSON-escaped Windows temp path and rewrote both PhoneConversation fixtures on every run.
describe("a conversation fixture's stable paths", () => {
  it("rewrites a JSON-escaped Windows temp folder and its kept paths as /kept", () => {
    const kept = "C:\\Users\\someone\\AppData\\Local\\Temp\\phone-conversation-a1b2c3";
    const pasted = `${kept}\\overflow\\pasted-12345678.txt`;
    const reading = {
      lastTurn: { text: `here is the build log\nfull text: ${pasted}` },
      sent: { thread: [{ files: [{ kind: "text", path: pasted }] }] },
    };
    const text = stableConversationFixture(reading, kept);
    expect(text).not.toContain("phone-conversation-");
    expect(text).not.toContain("C:");
    expect(JSON.parse(text)).toEqual({
      lastTurn: { text: "here is the build log\nfull text: /kept/overflow/pasted-00000001.txt" },
      sent: { thread: [{ files: [{ kind: "text", path: "/kept/overflow/pasted-00000001.txt" }] }] },
    });
  });

  it("writes the same fixture for two runs' own temporary folders", () => {
    const one = mkdtempSync(join(tmpdir(), "phone-conversation-"));
    const two = mkdtempSync(join(tmpdir(), "phone-conversation-"));
    try {
      const reading = (kept: string) => ({
        sent: { files: [{ path: join(kept, "overflow", "pasted-12345678.txt") }] },
      });
      const first = stableConversationFixture(reading(one), one);
      const second = stableConversationFixture(reading(two), two);
      expect(second).toBe(first);
      expect(first).toContain("/kept/overflow/pasted-00000001.txt");
      expect(first).not.toContain("phone-conversation-");
    } finally {
      rmSync(one, { recursive: true, force: true });
      rmSync(two, { recursive: true, force: true });
    }
  });
});
