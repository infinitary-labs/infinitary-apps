import { describe, expect, it } from "vitest";
import {
  CLAUDE_ACCESS_ACCOUNT_LABEL,
  CLAUDE_ACCESS_ALLOWANCE_TEXT,
  CLAUDE_ACCESS_IN_USE_TEXT,
  CLAUDE_ACCESS_LABEL,
  CLAUDE_ACCESS_PAUSED_SENTENCE,
  CLAUDE_ACCESS_REFUSED_LINE,
  CLAUDE_ACCESS_REFUSED_TEXT,
  CLAUDE_ACCESS_RENEW_WORDS,
  CLAUDE_ACCESS_SOURCES,
  CLAUDE_GATEWAY_LABEL,
  CLAUDE_GATEWAY_SOURCES,
  claudeAccessRefusedText,
} from "./claudeAccess";

/**
 * Every place a Claude account's access comes from says itself in the same
 * words on the row, in the first mate's pause line and on a crewmate's card,
 * and only a settings tier can name the address requests go to.
 */
describe("where a Claude account's access comes from", () => {
  it("has its words for every source", () => {
    for (const source of CLAUDE_ACCESS_SOURCES) {
      for (const words of [
        CLAUDE_ACCESS_LABEL,
        CLAUDE_ACCESS_IN_USE_TEXT,
        CLAUDE_ACCESS_ALLOWANCE_TEXT,
        CLAUDE_ACCESS_REFUSED_TEXT,
        CLAUDE_ACCESS_PAUSED_SENTENCE,
        CLAUDE_ACCESS_REFUSED_LINE,
        CLAUDE_ACCESS_RENEW_WORDS,
      ]) {
        expect(words[source]).toBeTruthy();
      }
      expect(CLAUDE_ACCESS_ACCOUNT_LABEL).toBeTruthy();
    }
  });

  it("lets only a settings tier name the address, never a setup token", () => {
    expect([...CLAUDE_GATEWAY_SOURCES]).toEqual(["organization", "claude-settings"]);
    expect([...CLAUDE_ACCESS_SOURCES]).toEqual([...CLAUDE_GATEWAY_SOURCES, "setup-token"]);
    for (const source of CLAUDE_GATEWAY_SOURCES) expect(CLAUDE_GATEWAY_LABEL[source]).toBeTruthy();
  });

  it("tells a refused setup token to be replaced, not renewed through a sign-in", () => {
    const text = claudeAccessRefusedText("Your first mate", "setup-token", "while it was working");
    expect(text).toContain("setup token");
    expect(text).toContain("while it was working");
    expect(text).toContain("Try again");
    expect(text).not.toContain("organization");
  });
});
