import * as m from "@shared/i18n/messages.generated";
import type { ModelSlotsView } from "@shared/modelSlots";
import type { RoutingSettings, RoutingWrite } from "@shared/quota";
import { allowanceProviderOf } from "@shared/quota";
import type { ThisMac } from "@shared/thisMac";
import { isView } from "../devices/viewWords";

/**
 * Whether the Advisor row shows. A view of an older home offers none, since
 * that home drops the pick unheard. A saved Opus keeps the row so Off stays
 * reachable after the last Claude model leaves a level; otherwise the row
 * shows only while a Claude model is in a level, as no other crewmate has an
 * advisor.
 */
export function advisorShown(
  thisMac: ThisMac | null,
  routing: RoutingSettings,
  models: ModelSlotsView["models"],
): boolean {
  if (isView(thisMac) && thisMac.claudeAdvisor !== true) return false;
  return (
    routing.claudeAdvisor === "opus" ||
    models.some(
      (model) => model.slots.length > 0 && allowanceProviderOf(model.provider) === "claude",
    )
  );
}

/**
 * Whether Claude crewmates may ask Opus for guidance (Settings → Models): one
 * pick for every Claude crewmate, saved with the routing settings. Shown
 * where a Claude model is in use, since no other crewmate has an advisor, and
 * while Opus is saved, so Off stays reachable after the last Claude model
 * leaves its level or the catalog empties.
 */
export function AdvisorControl({
  routing,
  onSave,
}: {
  routing: RoutingSettings;
  onSave: (settings: RoutingWrite) => void;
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
              dynamicRouting: true,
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
