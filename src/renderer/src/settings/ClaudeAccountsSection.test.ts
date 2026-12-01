import {
  CLAUDE_ACCOUNT_PROBLEMS,
  claudeAccountSaveSchema,
  claudeAccountsViewSchema,
} from "@shared/claudeAccounts";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { claudeAccountProblemWords, refusalLine, refusalWords } from "./ClaudeAccountsSection";

describe("what the Claude accounts section says about a refusal", () => {
  it("names the real reason Claude gave, not an allowance", () => {
    expect(refusalLine({ code: "oauth_org_not_allowed, HTTP 403", at: 1 })).toBe(
      m.claudeAccountsRefusalOrg(),
    );
    expect(refusalLine({ code: "billing_error, HTTP 402", at: 1 })).toBe(
      m.claudeAccountsRefusalBilling(),
    );
    expect(refusalLine({ at: 1 })).toBe(m.claudeAccountsRefusalPlain());
  });

  it("quotes a refusal it has no words for", () => {
    expect(refusalLine({ code: "some_new_refusal, HTTP 403", at: 1 })).toBe(
      m.claudeAccountsRefusalOther({ reason: "some_new_refusal, HTTP 403" }),
    );
    expect(refusalWords("some_new_refusal")).toBe("some_new_refusal");
  });

  it("words every save problem, and a refused token with what Claude said", () => {
    for (const problem of CLAUDE_ACCOUNT_PROBLEMS) {
      expect(claudeAccountProblemWords(problem).length).toBeGreaterThan(0);
    }
    expect(claudeAccountProblemWords("claude-refused", "oauth_org_not_allowed, HTTP 403")).toBe(
      m.claudeAccountsProblemClaudeRefused({ reason: m.claudeAccountsRefusalOrg() }),
    );
    expect(claudeAccountProblemWords("claude-refused")).toBe(
      m.claudeAccountsProblemClaudeRefusedPlain(),
    );
  });
});

describe("the shapes that cross the window", () => {
  it("takes a pasted token, a file or a program, and nothing else", () => {
    const base = { name: "Work" };
    expect(
      claudeAccountSaveSchema.safeParse({ ...base, from: { kind: "paste", token: "x" } }).success,
    ).toBe(true);
    expect(
      claudeAccountSaveSchema.safeParse({ ...base, from: { kind: "file", path: "/a" } }).success,
    ).toBe(true);
    expect(
      claudeAccountSaveSchema.safeParse({ ...base, from: { kind: "program", command: [] } })
        .success,
    ).toBe(false);
    expect(claudeAccountSaveSchema.safeParse({ ...base, from: { kind: "other" } }).success).toBe(
      false,
    );
  });

  it("describes each account as its own row with a status and no token", () => {
    const view = claudeAccountsViewSchema.parse({
      mode: "pinned",
      canPaste: true,
      runSettings: false,
      rows: [
        {
          id: "a",
          name: "A",
          source: "setup-token",
          origin: "app",
          pinned: true,
          inUse: true,
          measured: false,
        },
        {
          id: "b",
          name: "B",
          source: "file",
          origin: "app",
          pinned: false,
          inUse: false,
          measured: false,
          refused: { at: 1 },
        },
      ],
    });
    expect(view.rows.map((row) => row.id)).toEqual(["a", "b"]);
    expect(Object.keys(view.rows[0] ?? {})).not.toContain("token");
  });
});
