import { CONVERSE_TEXT_MAX_CHARS } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { VoiceInput } from "./VoiceInput";

// INF-8787: the captain expected the Continue writing mark "would only show when there's
// something already typed in the input", since an empty box already shows its placeholder.
it("shows the Continue writing mark only beside words in the message box", () => {
  const box = (value: string) =>
    renderToStaticMarkup(
      <VoiceInput value={value} keybindHint="press i to write a message" typingMark="I" />,
    );
  const empty = box("");
  expect(empty).toContain('placeholder="press i to write a message"');
  expect(empty).not.toContain("data-typing-mark");
  expect(box("Keep the project note")).toContain("data-typing-mark");
});

// Issue #2163: a message that holds words hides the placeholder that says it is
// transcribing, so its foot row says it instead; "Too long to send" still wins.
it("says it is transcribing in the foot row only while words fill the message box", () => {
  const box = (value: string) =>
    renderToStaticMarkup(
      <VoiceInput value={value} transcribing keybindHint={m.shellPromptTranscribing()} />,
    );
  const empty = box("");
  expect(empty).toContain(`placeholder="${m.shellPromptTranscribing()}"`);
  expect(empty).not.toContain("data-voice-input-foot");
  const words = box("Look at the failing build");
  expect(words).toContain("data-voice-input-transcribing");
  expect(words).not.toContain("data-voice-input-hint");
  const tooLong = box("a".repeat(CONVERSE_TEXT_MAX_CHARS + 1));
  expect(tooLong).toContain('data-voice-input-hint="too-long"');
  expect(tooLong).not.toContain("data-voice-input-transcribing");
});
