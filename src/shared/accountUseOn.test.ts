import { describe, expect, it } from "vitest";
import { leftOutOf, servesProjectWork, usedOn } from "./accountUseOn";

// The project's one rule (docs/subscriptions-tab.md, "A project's Account"):
// three accounts as the report of the fixed-account plan names them.
const CODEX = { key: "codex" };
const CLAUDE_A = { key: "claude-a" };
const CLAUDE_B = { key: "claude-b" };
const ON_ANOTHER_COMPUTER = { key: "claude-b@device-2" };

describe("which account may serve a project's work", () => {
  it("serves every account its Use on allows when the project fixed none", () => {
    for (const account of [CODEX, CLAUDE_A, CLAUDE_B]) {
      expect(servesProjectWork(account, { id: "p" })).toBe(true);
    }
    expect(servesProjectWork({ key: "claude-a", useOn: ["q"] }, { id: "p" })).toBe(false);
  });

  it("serves only the fixed account, of every provider", () => {
    const project = { id: "p", account: "claude-b" };
    expect(servesProjectWork(CLAUDE_B, project)).toBe(true);
    expect(servesProjectWork(CLAUDE_A, project)).toBe(false);
    expect(servesProjectWork(CODEX, project)).toBe(false);
    expect(leftOutOf(CLAUDE_A, project)).toBe("fixed");
  });

  it("tells a computer's account from the same id on this one", () => {
    const project = { id: "p", account: "claude-b@device-2" };
    expect(servesProjectWork(ON_ANOTHER_COMPUTER, project)).toBe(true);
    expect(servesProjectWork(CLAUDE_B, project)).toBe(false);
  });

  it("leaves the fixed account out when its own Use on does not take the project", () => {
    const project = { id: "p", account: "claude-b" };
    expect(leftOutOf({ ...CLAUDE_B, useOn: ["q"] }, project)).toBe("use-on");
    expect(servesProjectWork({ ...CLAUDE_B, useOn: ["p"] }, project)).toBe(true);
  });

  it("serves nothing when the fixed account is an empty key", () => {
    const project = { id: "p", account: "" };
    for (const account of [CODEX, CLAUDE_A, CLAUDE_B]) {
      expect(servesProjectWork(account, project)).toBe(false);
    }
  });

  it("leaves work tied to no project as Use on reads it", () => {
    expect(servesProjectWork(CLAUDE_A, { id: null })).toBe(usedOn(undefined, null));
    expect(servesProjectWork({ key: "claude-a", useOn: ["p"] }, { id: null })).toBe(false);
  });
});
