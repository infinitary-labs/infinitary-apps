import type { CrewSpeed } from "@shared/crewSpeed";
import * as m from "@shared/i18n/messages.generated";
import { offeringKey, type SlotModelView } from "@shared/modelSlots";
import { useState } from "react";
import { speedChoice } from "./speedWords";

/** One speed choice for the whole offering, never one for each intelligence level. */
export function SpeedControl({
  model,
  onSave,
}: {
  model: SlotModelView;
  onSave?: (key: string, speed: CrewSpeed) => Promise<boolean>;
}) {
  const [saves, setSaves] = useState(0);
  const [error, setError] = useState(false);
  const choice = speedChoice(model);
  if (!choice) return null;
  const save = async (speed: CrewSpeed) => {
    setError(false);
    setSaves((count) => count + 1);
    const made = await onSave?.(offeringKey(model), speed);
    setSaves((count) => count - 1);
    setError(!made);
  };
  return (
    <div className="fm-models-speed">
      <label>
        <span>{m.settingsSpeedCrewSpeed()}</span>
        <select
          aria-label={m.settingsSpeedLabel({ model: model.label })}
          aria-busy={saves > 0}
          value={choice.chosen}
          onChange={(event) => void save(event.currentTarget.value as CrewSpeed)}
        >
          {choice.options.map(({ speed, label, off }) => (
            <option key={speed} value={speed} disabled={off}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {choice.lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {error && <p role="alert">{m.settingsSpeedSaveFailed()}</p>}
    </div>
  );
}
