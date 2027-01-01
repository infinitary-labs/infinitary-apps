import * as m from "@shared/i18n/messages.generated";
import { useId } from "react";
import { useMicrophonePick } from "../call/useMicrophonePick";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { CHOICE_NOTE_STYLE } from "./SupportedChoices";

/** Which microphone calls listen to on this computer; the call's own row offers the same choice. */
export function CallMicrophoneRow() {
  const note = useId();
  const pick = useMicrophonePick(m.settingsLiveVoiceMicrophone(), true);
  return (
    <div
      data-live-voice-microphone=""
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}
    >
      <label
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-3)" }}
      >
        <span style={{ flex: "1 1 auto", fontSize: "var(--text-sm)", color: "var(--fg-1)" }}>
          {pick.label}
        </span>
        <select
          aria-describedby={note}
          value={pick.picked}
          onChange={(event) => pick.onPick(event.target.value)}
          style={{ ...FIRSTMATE_SELECT_STYLE, fontFamily: "var(--font-ui)", minWidth: 0 }}
        >
          {pick.choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <span id={note} style={CHOICE_NOTE_STYLE}>
        {m.settingsLiveVoiceMicrophoneNote()}
      </span>
    </div>
  );
}
