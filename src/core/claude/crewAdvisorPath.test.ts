import { afterEach, describe, expect, it } from "vitest";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { crewHostedTools, savedAdvisor } from "../orchestrator/crewHostedTools";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor } from "../paths";
import { LOCAL_MACHINE_ID, type SessionBinding } from "../session/session";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";

afterEach(scriptedRecordsFlushed);

// The captain: "Show Opus advice from the saved setting, then Off on a fresh
// session." The live proof hands the pick to claudeSessionOptions directly;
// this follows the saved pick through the crew's serving, the session spec and
// the Claude session to the options the client is started with, with no model
// call.
const binding: SessionBinding = { backend: "claude", accountId: "acct_claude" };

async function startedOptions(settings: SettingsStore, crewmate: { fenced?: true } = {}) {
  const crew = {
    ...crewmateToolDelegate(),
    machineId: LOCAL_MACHINE_ID,
    cwd: scratchDir("advisor-path-work-"),
    model: { provider: CLAUDE_MODEL_PROVIDER, id: "claude-sonnet-5-5" },
    ...crewmate,
  };
  const spec = crewmateSessionSpec(
    appPathsFor(scratchDir("advisor-path-app-")),
    { ...crew, ...crewHostedTools({ advisor: savedAdvisor(settings) }, "task-1", crew, binding) },
    binding,
  );
  const { factory, harness } = scriptedClaudeQuery({
    onInput: (_message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: scratchDir("advisor-path-claude-"),
    query: factory,
  }).open(spec);
  try {
    await session.prompt("Start the work.");
    return harness().options.settings;
  } finally {
    harness().end();
    session.dispose();
    await session.closed();
  }
}

describe("the saved Advisor pick reaching a fresh Claude crewmate's client", () => {
  it("starts with Opus when saved Opus, then without it on the next fresh session after Off", async () => {
    const settings = new SettingsStore(openInMemoryDatabase());
    expect(await startedOptions(settings)).not.toHaveProperty("advisorModel");

    settings.setRoutingSettings({ dynamicRouting: true, claudeAdvisor: "opus" });
    expect(await startedOptions(settings)).toMatchObject({ advisorModel: "opus" });

    settings.setRoutingSettings({ dynamicRouting: true, claudeAdvisor: "off" });
    expect(await startedOptions(settings)).not.toHaveProperty("advisorModel");
  });

  it("starts a fenced reader without it even when Opus is saved", async () => {
    const settings = new SettingsStore(openInMemoryDatabase());
    settings.setRoutingSettings({ dynamicRouting: true, claudeAdvisor: "opus" });
    expect(await startedOptions(settings, { fenced: true })).not.toHaveProperty("advisorModel");
  });
});
