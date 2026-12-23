import type { ActionLine } from "./actions";
import type { LiveVoiceView } from "./liveVoice";
import { liveVoiceStyleSetSchema } from "./liveVoiceStyle";

/** The settings a request changed, in the words of its saved title. */
function doneParts(v: Record<string, unknown>): string[] {
  const speaker = v.speaker as { model: string; speaker: string | null } | undefined;
  return [
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    ...(v.pace ? [`pace ${String(v.pace)}`] : []),
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    ...(v.wait ? [`wait ${String(v.wait)}`] : []),
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    ...(speaker ? [`${speaker.model} voice ${speaker.speaker ?? "standard"}`] : []),
  ];
}

/**
 * The catalog line for how calls sound (docs/live-voice.md, "How it
 * sounds"): the request Settings → Intelligence → Live voice sends, on the
 * captain's ask, so a lasting "talk slower on calls" said on a call, or on a
 * phone, which has no Live voice settings, changes the setting. It is no
 * consent ground: the provider a call reaches and what leaves the computer
 * stay as they were.
 */
export const liveVoiceStyleLines = {
  "live-voice-style": {
    fields: ["pace", "wait", "speaker"],
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:live-voice:style",
    current: "inf:settings:live-voice",
    value: liveVoiceStyleSetSchema,
    // i18n-exempt: served to the first mate, a model, never shown
    line: 'Set how calls with the captain sound when asked, such as "talk slower on calls from now on": pace "slower", "standard" or "faster"; wait "standard" or "longer" (more time before the voice answers, for someone who pauses mid-thought); or speaker { source, model, speaker } for one live voice model, with an id from that model\'s speakers or null for its standard one. Every model shares pace and wait. The current value lists the picked model\'s speakers and says which settings it takes; a call open now changes at its next pause.',
    toRequest: (v) => [v],
    readValue: (c) => {
      const view = c as LiveVoiceView;
      const style = view.style;
      if (!style) return { pace: "standard", wait: "standard" };
      const pick = style.pick;
      return {
        pace: style.pace,
        wait: style.wait,
        ...(pick
          ? {
              picked: {
                source: pick.source,
                model: pick.model,
                speaker: pick.speaker ?? pick.standard,
                takes: { speed: pick.pace === "field", wait: pick.wait },
                speakers: pick.speakers.map((row) => ({
                  id: row.id,
                  ...(row.style ? { style: row.style } : {}),
                  ...(row.languages ? { languages: row.languages } : {}),
                })),
                ...(pick.refused ? { refused: pick.refused } : {}),
              },
            }
          : {}),
      };
    },
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    done: (v) => `set calls to ${doneParts(v).join(", ")}`,
  },
} as const satisfies Record<string, ActionLine>;
