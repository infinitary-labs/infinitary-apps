import * as m from "@shared/i18n/messages.generated";
import { READ_SPEED_MAX, READ_SPEED_MIN, READ_SPEED_STEP } from "@shared/preferences";
import "../ambient/soundControl.css";
import "./cardReader.css";
import { menuKeys, NameArrow, PillRange, usePill } from "../ambient/pill";
import { useCommandKeys } from "../app/keyHints";
import { useShellStore } from "../app/store";
import { IconButton } from "../design";
import { stepReader, toggleReaderPause, useReader } from "./cardReader";
import { steppedReadSpeed, useVoiceListAsk } from "./readerControl";

// Lucide `speech`, with the sound button's 1.5 stroke.
const MARK = (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8.8 20v-4.1l1.9.2a2.3 2.3 0 0 0 2.164-2.1V8.3A5.37 5.37 0 0 0 2 8.25c0 2.8.656 3.054 1 4.55a5.77 5.77 0 0 1 .029 2.758L2 20" />
    <path d="M19.8 17.8a7.5 7.5 0 0 0 .003-10.6" />
    <path d="M17 15a3.5 3.5 0 0 0-.025-4.975" />
  </svg>
);

const step = (path: string) => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={path} />
  </svg>
);
const ICONS = {
  back: step("m15 18-6-6 6-6"),
  next: step("m9 18 6-6-6-6"),
  pause: step("M10 5v14M14 5v14"),
  play: step("M7 5l11 7-11 7z"),
};

const clearVoiceListAsk = () => useVoiceListAsk.setState({ asked: false });

const speedWords = (speed: number) => m.shellReadAloudSpeedValue({ speed: String(speed) });

/**
 * The Read aloud button, shown whether reading is on or off, before the sound
 * button (docs/read-aloud.md): a press turns Settings' Read cards aloud
 * switch on or off. Resting the pointer on it, or Tab to it, opens a pill
 * with Back, Pause and Next by sentence, the count, the voice and the speed;
 * both are kept as last played.
 */
export function ReadAloudControl() {
  const on = useShellStore((s) => s.readAloud);
  const setOn = useShellStore((s) => s.setReadAloud);
  const speed = useShellStore((s) => s.readSpeed);
  const setSpeed = useShellStore((s) => s.setReadSpeed);
  const setVoice = useShellStore((s) => s.setReadVoice);
  const error = useShellStore((s) =>
    s.appearanceError?.choice === "readAloud" ||
    s.appearanceError?.choice === "readSpeed" ||
    s.appearanceError?.choice === "readVoice"
      ? s.appearanceError.message
      : undefined,
  );
  const { phase, index, count, voices, voice, available } = useReader();
  const reading = phase === "reading" || phase === "paused";
  const asked = useVoiceListAsk((s) => s.asked);
  const pill = usePill(asked, clearVoiceListAsk);
  const { open, listOpen, button, list } = pill;
  const keys = useCommandKeys("reader.toggle");
  const backKeys = useCommandKeys("reader.previous");
  const pauseKeys = useCommandKeys("reader.pause");
  const nextKeys = useCommandKeys("reader.next");
  const voiceName =
    voices.find((each) => each.id === voice)?.name ?? m.settingsSoundReadVoiceBest();
  const label = on ? m.shellReadAloudStop() : m.shellReadAloudStart();
  return (
    <div
      data-reader-control=""
      data-off={!on || undefined}
      data-reading={phase === "reading" || undefined}
      {...pill.group((up) => setSpeed(steppedReadSpeed(speed, up ? 1 : -1)))}
    >
      <IconButton
        ref={button}
        label={label}
        {...keys}
        off={!available && !on}
        restWords={error ?? (!available ? m.shellReadAloudNoVoice() : undefined)}
        tone={phase === "reading" ? "accent" : on ? "neutral" : "quiet"}
        onClick={() => setOn(!on)}
      >
        {MARK}
      </IconButton>
      <div className="ambient-volume-reveal" data-open={open || undefined} inert={!open}>
        <div className="ambient-volume-pill">
          {reading && (
            <>
              <IconButton
                size={22}
                label={m.shellReadAloudBack()}
                {...backKeys}
                onClick={() => stepReader(-1)}
              >
                {ICONS.back}
              </IconButton>
              <IconButton
                size={22}
                label={phase === "paused" ? m.shellReadAloudCarryOn() : m.shellReadAloudPause()}
                {...pauseKeys}
                onClick={() => toggleReaderPause()}
              >
                {phase === "paused" ? ICONS.play : ICONS.pause}
              </IconButton>
              <IconButton
                size={22}
                label={m.shellReadAloudNext()}
                {...nextKeys}
                onClick={() => stepReader(1)}
              >
                {ICONS.next}
              </IconButton>
              <span className="ambient-volume-percent" data-reader-count="">
                {m.shellReadAloudCount({ current: String(index + 1), total: String(count) })}
              </span>
              <span className="ambient-pill-rule" aria-hidden="true" />
            </>
          )}
          <button
            {...pill.nameButton}
            type="button"
            className="ambient-style-name"
            data-reader-voice-name=""
            aria-haspopup="menu"
            aria-expanded={listOpen}
            aria-label={m.shellReadAloudVoiceNamed({ name: voiceName })}
          >
            <span>{voiceName}</span>
            <NameArrow />
          </button>
          {listOpen && (
            <VoiceList ref={list} voices={voices} chosen={voice} onPick={(id) => setVoice(id)} />
          )}
          <span className="ambient-pill-rule" aria-hidden="true" />
          <PillRange
            value={speed}
            min={READ_SPEED_MIN}
            max={READ_SPEED_MAX}
            step={READ_SPEED_STEP}
            label={m.shellReadAloudSpeed()}
            text={speedWords(speed)}
            onChange={setSpeed}
          />
        </div>
      </div>
    </div>
  );
}

/** The computer's own voices in the app's language, as the sound button's style list shows its styles. */
function VoiceList({
  ref,
  voices,
  chosen,
  onPick,
}: {
  ref: React.Ref<HTMLDivElement>;
  voices: { id: string; name: string; lang: string }[];
  chosen: string;
  onPick: (id: string) => void;
}) {
  return (
    <div
      ref={ref}
      className="ambient-style-list"
      role="menu"
      aria-label={m.shellReadAloudVoices()}
      data-reader-voice-list=""
      onKeyDown={menuKeys}
    >
      <div className="ambient-style-groups">
        <div className="ambient-style-rows">
          {voices.map((voice) => (
            <button
              key={voice.id}
              type="button"
              role="menuitemradio"
              className="ambient-style-row"
              aria-checked={voice.id === chosen}
              tabIndex={voice.id === chosen ? 0 : -1}
              data-reader-voice-option={voice.id}
              onClick={() => onPick(voice.id)}
            >
              <span>{voice.name}</span>
              <svg
                className="ambient-style-on"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  d="M5 12.5l4.5 4.5L19 7.5"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
              </svg>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
