import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { claudeSessionOptions } from "../claude/claudeSessionOptions";
import { crewHostedTools, savedAdvisor } from "../orchestrator/crewHostedTools";
import type { CrewmateSpec } from "../orchestrator/crewSession";
import type { SessionBinding } from "../session/session";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";

// The captain: "Show Opus advice from the saved setting, then Off on a fresh
// session." The live proof hands the pick to claudeSessionOptions directly;
// this follows the saved pick through the crew's own wiring to a fresh
// crewmate's session settings, with no model call.
const claude: SessionBinding = { backend: "claude", accountId: "acct_claude" };

function freshCrewmateSettings(
  settings: SettingsStore,
  crewmate: Partial<CrewmateSpec> = {},
  binding: SessionBinding = claude,
) {
  const served = crewHostedTools(
    { advisor: savedAdvisor(settings) },
    "task-1",
    crewmate as CrewmateSpec,
    binding,
  );
  return claudeSessionOptions({
    spec: {
      ...codingSpec({
        binding,
        cwd: ".",
        model: { provider: "anthropic-claude", id: "claude-sonnet-5-5" },
      }),
      ...(served.advisor ? { advisor: served.advisor } : {}),
    },
    env: {},
    executable: undefined,
    stderr: () => {},
    ...(served.advisor ? { advisor: served.advisor() } : {}),
    attachment: { model: "claude-sonnet-5-5", session: { sessionId: randomUUID() } },
  }).settings;
}

describe("the saved Advisor pick reaching a fresh Claude crewmate", () => {
  // Building the client's options sets this process-wide name, which the
  // shared-worker leak guard (tests/helpers/pureProject.ts) would report.
  afterEach(() => {
    delete process.env.NoDefaultCurrentDirectoryInExePath;
  });

  it("gives Opus when saved Opus, then none on the next fresh session after Off", () => {
    const settings = new SettingsStore(openInMemoryDatabase());
    expect(freshCrewmateSettings(settings)).not.toHaveProperty("advisorModel");

    settings.setRoutingSettings({ dynamicRouting: true, claudeAdvisor: "opus" });
    expect(freshCrewmateSettings(settings)).toMatchObject({ advisorModel: "opus" });

    settings.setRoutingSettings({ dynamicRouting: true, claudeAdvisor: "off" });
    expect(freshCrewmateSettings(settings)).not.toHaveProperty("advisorModel");
  });

  it("gives nothing to a fenced reader or to another provider's crewmate", () => {
    const settings = new SettingsStore(openInMemoryDatabase());
    settings.setRoutingSettings({ dynamicRouting: true, claudeAdvisor: "opus" });
    expect(
      crewHostedTools(
        { advisor: savedAdvisor(settings) },
        "t",
        { fenced: true } as CrewmateSpec,
        claude,
      ),
    ).not.toHaveProperty("advisor");
    expect(
      crewHostedTools(
        { advisor: savedAdvisor(settings) },
        "t",
        {} as CrewmateSpec,
        {
          backend: "pi",
        } as SessionBinding,
      ),
    ).not.toHaveProperty("advisor");
  });
});
