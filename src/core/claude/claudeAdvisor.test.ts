import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { claudeSessionOptions } from "./claudeSessionOptions";

// SCR-62's findings: the Advisor setting hands a Claude crewmate
// `advisorModel` "opus" in its flag settings, never the client's `--advisor`
// flag or its experimental-tool environment switch, and a crewmate already
// on Opus or Fable gets none.
function options(advisor: "off" | "opus" | undefined, model: string, builtins?: "none") {
  const spec = codingSpec({
    binding: { backend: "claude", accountId: "acct_claude" },
    cwd: ".",
    model: { provider: "anthropic-claude", id: model },
  });
  return claudeSessionOptions({
    spec: builtins ? { ...spec, builtins } : spec,
    env: {},
    executable: undefined,
    stderr: () => {},
    ...(advisor ? { advisor } : {}),
    attachment: { model, session: { sessionId: randomUUID() } },
  });
}

describe("a Claude crewmate's advisor", () => {
  it.each(["claude-sonnet-5-5", "claude-haiku-5-5"])(
    "is Opus, in the settings, for %s when the pick is Opus",
    (model) => {
      const opened = options("opus", model);
      expect(opened.settings).toMatchObject({ advisorModel: "opus" });
      expect(opened.extraArgs ?? {}).not.toHaveProperty("advisor");
      expect(opened.env ?? {}).not.toHaveProperty("CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL");
    },
  );

  it.each([undefined, "off" as const])("is absent when the pick is %s", (pick) => {
    expect(options(pick, "claude-sonnet-5-5").settings).not.toHaveProperty("advisorModel");
  });

  it.each(["claude-opus-5-5", "claude-fable-5-2"])(
    "is absent for %s, which is as strong",
    (model) => {
      expect(options("opus", model).settings).not.toHaveProperty("advisorModel");
    },
  );

  it("is absent from a session without the coding set", () => {
    expect(options("opus", "claude-sonnet-5-5", "none").settings).not.toHaveProperty(
      "advisorModel",
    );
  });
});
