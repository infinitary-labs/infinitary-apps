import { describe, expect, it } from "vitest";
import type { ModelCheck } from "./modelCheck";
import { settingsActs } from "./settingsActs";

describe("what the first mate is told after a Claude models check", () => {
  // An older Claude Code hides Opus 5.6 and Sonnet 5.6 (first listed by
  // 2.1.354): the answer names each model and the version it needs, so the
  // first mate blames the Claude Code, not the account.
  it("names each model an older Claude Code lacks and the version that lists it", () => {
    const result: ModelCheck = {
      outcome: "checked",
      list: {
        client: "claude-code",
        clientVersion: "2.1.352",
        newModels: [],
        needsNewerClient: [
          { id: "claude-opus-5-6", name: "Claude Opus 5.6", needs: "2.1.354" },
          { id: "claude-sonnet-5-6", needs: "2.1.354" },
        ],
      },
    };
    expect(settingsActs["models-check"].answers(result)).toEqual({
      outcome: "checked",
      newModels: [],
      client: "claude-code",
      clientVersion: "2.1.352",
      needsNewerClient: [
        { id: "claude-opus-5-6", name: "Claude Opus 5.6", needs: "2.1.354" },
        { id: "claude-sonnet-5-6", needs: "2.1.354" },
      ],
    });
  });
});
