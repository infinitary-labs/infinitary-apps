import type { ClaudeAdvisor } from "@shared/quota";
import type { SessionBinding } from "../session/session";
import type { SettingsStore } from "../storage/settingsStore";
import { crewImages } from "./crewImages";
import type { CrewmateSpec } from "./crewSession";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { crewWebSearch } from "./crewWebSearch";

/**
 * The hosted-tool calls a crewmate session opening now is served, each by
 * its own list in Settings > Intelligence: web search (`crewWebSearch`,
 * docs/web-search.md) and pictures (`crewImages`, docs/image-generation.md).
 */
export function crewHostedTools(
  options: Pick<CrewSupervisorOptions, "webSearch" | "images" | "machines" | "advisor">,
  taskId: string,
  crewmate: CrewmateSpec,
  binding: SessionBinding,
): ReturnType<typeof crewWebSearch> &
  ReturnType<typeof crewImages> &
  Pick<CrewmateSpec, "advisor"> {
  return {
    // Only a Claude crewmate has the client's advisor; a reader has no use for it.
    ...(binding.backend === "claude" && !crewmate.fenced && options.advisor
      ? { advisor: options.advisor }
      : {}),
    ...crewWebSearch(options, taskId, crewmate, binding),
    ...crewImages(options, taskId, crewmate, binding),
  };
}

/** The Advisor pick as saved at the home, read each time a Claude crewmate's client starts. */
export function savedAdvisor(settings: Pick<SettingsStore, "getRoutingSettings">) {
  return (): ClaudeAdvisor => settings.getRoutingSettings().claudeAdvisor ?? "off";
}
