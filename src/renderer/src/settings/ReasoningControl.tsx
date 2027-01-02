import * as m from "@shared/i18n/messages.generated";
import { offeringKey, type ReasoningPick, type Slot, type SlotModelView } from "@shared/modelSlots";
import { useState } from "react";
import { Button } from "../design";
import { pickWord, REASONING_WORDS, reasoningChoice, reasoningLabel } from "./reasoningWords";

/** One control reaches only this offering in this level. */
export function ReasoningControl({
  model,
  slot,
  onSave,
}: {
  model: SlotModelView;
  slot: Slot;
  onSave?: (key: string, slot: Slot, value: ReasoningPick | null) => Promise<boolean>;
}) {
  const [saves, setSaves] = useState(0);
  const [error, setError] = useState(false);
  const save = async (value: ReasoningPick | null) => {
    setError(false);
    setSaves((count) => count + 1);
    const made = await onSave?.(offeringKey(model), slot, value);
    setSaves((count) => count - 1);
    setError(!made);
  };
  const { chosen, offered, unavailable, fixed } = reasoningChoice(model, slot);
  return (
    <span className="fm-models-reasoning">
      {offered.length > 0 ? (
        <select
          aria-label={reasoningLabel(model, slot)}
          value={chosen ?? ""}
          aria-busy={saves > 0}
          onChange={(event) => void save((event.currentTarget.value as ReasoningPick | "") || null)}
        >
          <option value="">{REASONING_WORDS.useLevelDefault}</option>
          {unavailable && (
            <option value={chosen} disabled>
              {unavailable}
            </option>
          )}
          {offered.map((level) => (
            <option key={level} value={level}>
              {pickWord(level)}
            </option>
          ))}
        </select>
      ) : (
        <span>{fixed}</span>
      )}
      {chosen && offered.length === 0 && (
        <Button variant="ghost" size="sm" onClick={() => void save(null)}>
          {REASONING_WORDS.useLevelDefault}
        </Button>
      )}
      {error && (
        <span role="alert" className="fm-models-hint">
          {m.settingsReasoningSaveFailed()}
        </span>
      )}
    </span>
  );
}
