import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { useDictationField } from "../../src/renderer/src/app/dictationField";
import { useShellStore } from "../../src/renderer/src/app/store";
import { VoiceNotice } from "../../src/renderer/src/app/VoiceNotice";
import { type Listening, voiceController } from "../../src/renderer/src/voice/voiceController";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { messageBox, messageBoxLocator } from "./prompt";
import { openSize, openWindow } from "./window";

/**
 * Words show in the draft as the person says them and are corrected a piece
 * at a time (outside issue #2389; docs/composer.md, "Talking for a long time"):
 * each piece follows the one before it wherever the caret stood, the draft
 * is there to be read, and its newest line stays in view. Only a real field
 * shows this: a value set by script moves its caret to the end.
 */

let listening: Listening | undefined;
vi.spyOn(voiceController, "start").mockImplementation(async (opened) => {
  listening = opened;
});
vi.spyOn(voiceController, "abandon").mockImplementation(() => {});

async function startTalking(): Promise<void> {
  await expect
    .poll(() => {
      const { dictation, voiceSupported, voiceModelReady } = useShellStore.getState();
      return dictation?.enabled && voiceSupported && voiceModelReady;
    })
    .toBe(true);
  listening = undefined;
  useShellStore.getState().startRecording();
  await expect.poll(() => listening).toBeDefined();
}

test("pieces land one after another mid-draft, readable and in view, and Escape takes them out", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  // A computer whose own speech helper is ready, as an installed app's is.
  bridge.answer("inf:voice:recognizer", { where: "helper" });
  bridge.answer("inf:voice:status", { modelReady: true, firstUse: false });
  bridge.answer("inf:voice:mic-access", { access: "granted" });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  const box = messageBox() as HTMLTextAreaElement;
  const draft = "Plan the release: then rest.";
  await userEvent.fill(messageBoxLocator(), draft);
  await userEvent.keyboard("{ArrowLeft>11/}");
  await expect.poll(() => box.selectionEnd).toBe("Plan the release:".length);

  await startTalking();
  await expect.poll(() => getComputedStyle(box).opacity).toBe("0.55");
  listening?.onHeard(0, "first the");
  await expect.poll(() => box.selectionEnd).toBe("Plan the release: first the".length);
  listening?.onHeard(0, "first the nodes");
  listening?.onHeard(1, "then the");
  await expect.poll(() => box.value).toBe("Plan the release: first the nodes then the then rest.");
  listening?.onWords(0, "first the notes,");
  listening?.onWords(1, "then the build.");
  await expect
    .poll(() => box.value)
    .toBe("Plan the release: first the notes, then the build. then rest.");
  await expect
    .poll(() => box.selectionEnd)
    .toBe("Plan the release: first the notes, then the build.".length);
  await expect.poll(() => getComputedStyle(box).opacity).toBe("1");
  expect(box.readOnly).toBe(true);

  // Escape is the person's way to drop the recording with what it wrote.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => box.value).toBe(draft);

  // Past the box's eight lines, its last line of words is the one shown.
  await userEvent.fill(messageBoxLocator(), "");
  await startTalking();
  for (let piece = 0; piece < 12; piece++) {
    const before = box.value.length;
    listening?.onHeard(
      piece,
      "The English forwarded to the French baskets of flowers to greet the arrival of the young princess.",
    );
    await expect.poll(() => box.value.length).toBeGreaterThan(before);
  }
  expect(box.scrollHeight).toBeGreaterThan(box.clientHeight + 1);
  await expect
    .poll(() => Math.round(box.scrollHeight - box.scrollTop - box.clientHeight))
    .toBeLessThanOrEqual(1);
  useShellStore.getState().abandonRecording();
});

// The live words brought a second model, so each ask names what this computer would fetch.
test("an ask for a download names its size: both models, the live one alone, or Whisper alone in the window", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(<VoiceNotice width="100%" />);
  for (const [voicePlace, asks, words] of [
    ["helper", "dictation", "Voice needs a one-time model download (about 2.3 GB)."],
    ["helper", "live-words", "That takes one more download (about 0.7 GB)."],
    ["window", "dictation", "Voice needs a one-time model download (about 1.6 GB)."],
  ] as const) {
    useShellStore.setState({ voicePlace, voiceNotice: { kind: "consent", asks } });
    await expect.poll(() => host.innerText).toContain(words);
  }
  root.unmount();
  host.remove();
});

test("a field that records leaves the focus where the person moved it, and only the last words bring it back", async () => {
  function Reply() {
    const element = useRef<HTMLTextAreaElement>(null);
    const [text, setText] = useState("Looks good");
    const dictation = useDictationField(element, () => text, setText);
    return (
      <>
        <textarea
          ref={element}
          aria-label="Reply"
          value={text}
          data-dimmed={dictation.dimmed}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="button">Elsewhere</button>
      </>
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(<Reply />);
  await expect.poll(() => host.querySelector("textarea")).not.toBeNull();
  const reply = host.querySelector("textarea") as HTMLTextAreaElement;
  const elsewhere = host.querySelector("button") as HTMLButtonElement;
  reply.focus();
  reply.setSelectionRange(10, 10);
  await startTalking();
  await expect.poll(() => reply.dataset.dimmed).toBe("true");
  elsewhere.focus();
  listening?.onWords(0, "once the notes are in.");
  await expect.poll(() => reply.value).toBe("Looks good once the notes are in. ");
  expect(document.activeElement).toBe(elsewhere);
  await expect.poll(() => reply.dataset.dimmed).toBe("false");
  useShellStore.getState().abandonRecording();
  await expect.poll(() => reply.value).toBe("Looks good");
  expect(document.activeElement).toBe(elsewhere);

  reply.focus();
  reply.setSelectionRange(10, 10);
  await startTalking();
  elsewhere.focus();
  vi.spyOn(voiceController, "finish").mockImplementationOnce(async () =>
    listening?.onWords(0, "to me."),
  );
  useShellStore.getState().acceptRecording();
  await expect.poll(() => reply.value).toBe("Looks good to me. ");
  expect(document.activeElement).toBe(reply);
  root.unmount();
  host.remove();
});
