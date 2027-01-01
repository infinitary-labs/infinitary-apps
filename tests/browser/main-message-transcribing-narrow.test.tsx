import { CONVERSE_TEXT_MAX_CHARS } from "@shared/cards";
import { COMPOSER_COUNT_FROM } from "@shared/composer";
import { EMPTY_FIRST_RUN } from "@shared/firstRun";
import * as m from "@shared/i18n/messages.generated";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { inputPlaceholder } from "../../src/renderer/src/app/HomePrompt";
import { lineWidthIn } from "../../src/renderer/src/design/core/ComposerField";
import { VoiceInput } from "../../src/renderer/src/design/voice/VoiceInput";
import "../../src/renderer/src/design/styles.css";

/**
 * Issue #2163's transcribing words in the main message's foot row at its
 * narrowest, 328 px (design skill VoiceInput, "The stage lifts"), beside the
 * count a near-limit draft shows and Interrupt: the words keep one line, so
 * the box keeps the height it had while recording.
 */

const NARROWEST = 328;
const DRAFT = "a".repeat(Math.ceil(COMPOSER_COUNT_FROM * CONVERSE_TEXT_MAX_CHARS));

test("the transcribing words keep one line beside the count and Interrupt in the narrowest box", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = (mode: "idle" | "recording", transcribing: boolean) =>
    flushSync(() =>
      root.render(
        <VoiceInput
          mode={mode}
          transcribing={transcribing}
          width={NARROWEST}
          value={DRAFT}
          interrupt={{ onInterrupt: () => {}, stopping: false }}
        />,
      ),
    );
  const shell = () =>
    host.querySelector("[data-voice-input-shell]")?.getBoundingClientRect().height;
  const words = () => host.querySelector<HTMLElement>("[data-voice-input-transcribing]");
  try {
    draw("recording", false);
    const recording = shell();
    draw("idle", true);
    expect(host.querySelector('[data-composer-count="near"]')).not.toBeNull();
    expect(host.querySelector("[data-interrupt-firstmate]")).not.toBeNull();
    // The full form where it fits, else the narrow one, never cut short.
    await expect
      .poll(() => {
        const line = words();
        return line && line.scrollWidth <= line.clientWidth ? line.textContent : null;
      })
      .toBeOneOf([m.shellPromptTranscribing(), m.shellPromptTranscribingShort()]);
    expect(shell()).toBe(recording);
  } finally {
    root.unmount();
    host.remove();
  }
});

test("the main message's placeholder measure keeps its own font after the transcribing words measure theirs", () => {
  const set = (fontSize: string, text: string) => {
    const element = document.createElement("span");
    element.style.fontSize = fontSize;
    element.style.whiteSpace = "nowrap";
    element.textContent = text;
    document.body.append(element);
    return element;
  };
  const placeholder = inputPlaceholder({
    firstRun: { ...EMPTY_FIRST_RUN, welcomedAt: 1, gateOpen: false },
    voiceSupported: true,
    dictation: { enabled: true, key: "AltRight" },
    transcribing: false,
  })[0];
  const field = set("var(--text-md)", placeholder);
  const foot = set("var(--text-sm)", m.shellPromptTranscribing());
  try {
    const fieldWidth = lineWidthIn(getComputedStyle(field));
    const footWidth = lineWidthIn(getComputedStyle(foot));
    if (!fieldWidth || !footWidth) throw new Error("The page has no canvas to measure with");
    const drawn = (element: HTMLElement) => element.getBoundingClientRect().width;
    expect(fieldWidth(placeholder)).toBeCloseTo(drawn(field), 0);
    expect(footWidth(m.shellPromptTranscribing())).toBeCloseTo(drawn(foot), 0);
    expect(fieldWidth(placeholder)).toBeCloseTo(drawn(field), 0);
  } finally {
    field.remove();
    foot.remove();
  }
});
