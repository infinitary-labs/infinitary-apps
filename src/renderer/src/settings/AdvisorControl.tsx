import * as m from "@shared/i18n/messages.generated";
import type { RoutingSettings } from "@shared/quota";

/**
 * Whether Claude crewmates may ask Opus for guidance (Settings → Models): one
 * pick for every Claude crewmate, saved with the routing settings. Shown only
 * where a Claude model is in use, since no other crewmate has an advisor.
 */
export function AdvisorControl({
  routing,
  onSave,
}: {
  routing: RoutingSettings;
  onSave: (settings: RoutingSettings) => void;
}) {
  const chosen = routing.claudeAdvisor ?? "off";
  return (
    <div className="fm-models-speed">
      <label>
        <span>{m.settingsAdvisorLabel()}</span>
        <select
          value={chosen}
          onChange={(event) =>
            onSave({
              ...routing,
              claudeAdvisor: event.currentTarget.value === "opus" ? "opus" : "off",
            })
          }
        >
          <option value="off">{m.settingsAdvisorOff()}</option>
          <option value="opus">{m.settingsAdvisorOpus()}</option>
        </select>
      </label>
      <p>{m.settingsAdvisorHint()}</p>
    </div>
  );
}
