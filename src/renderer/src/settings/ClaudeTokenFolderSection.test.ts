import {
  claudeTokenFolderViewSchema,
  MINT_PROBLEMS,
  TOKEN_PASS_REASONS,
} from "@shared/claudeTokenFolder";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { MINT_PROBLEM_WORDS, PASS_WORDS, routeWarnings } from "./ClaudeTokenFolderSection";

const view = claudeTokenFolderViewSchema.parse({
  folder: "/home/p/.config/claude-tokens",
  folderSource: "default",
  exists: true,
  tokens: [
    { account: "mel", digest: "0123456789abcdef", health: "usable", inUse: true, pinned: false },
  ],
  passedOver: [],
  route: "folder",
  pinnedUnusable: false,
  terminalTokenSet: false,
  canAdd: true,
});

describe("what the Claude token section says", () => {
  it("is quiet when a launch uses the folder", () => {
    expect(routeWarnings(view)).toEqual([]);
  });

  it("says when a launch would sign in another way, and offers the way back", () => {
    expect(routeWarnings({ ...view, route: "sign-in" })).toEqual([
      m.settingsClaudeTokensRouteSignIn(),
    ]);
    expect(routeWarnings({ ...view, route: "run-settings" })).toEqual([
      m.settingsClaudeTokensRouteRunSettings(),
    ]);
  });

  it("says a terminal token is ignored and a pinned account that cannot serve", () => {
    expect(
      routeWarnings({ ...view, terminalTokenSet: true, pinned: "ghost", pinnedUnusable: true }),
    ).toEqual([
      m.settingsClaudeTokensTerminal(),
      m.settingsClaudeTokensPinnedUnusable({ account: "ghost" }),
    ]);
  });

  it("words every reason a file is passed over, naming the file, and every guided-add problem", () => {
    for (const reason of TOKEN_PASS_REASONS) {
      expect(PASS_WORDS[reason]("a.token")).toContain("a.token");
    }
    for (const problem of MINT_PROBLEMS) {
      expect(MINT_PROBLEM_WORDS[problem]().length).toBeGreaterThan(0);
    }
  });

  it("carries no token value in the view's shape", () => {
    expect(Object.keys(claudeTokenFolderViewSchema.shape.tokens.element.shape).sort()).toEqual([
      "account",
      "digest",
      "health",
      "inUse",
      "pinned",
    ]);
  });
});
