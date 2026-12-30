import { expect, test } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The lines that ask before a speech model is downloaded (docs/composer.md,
 * "Voice"). Words while the person talks (outside issue #2389) brought a
 * second model, so each ask names what this computer would fetch.
 */

test("each ask for a download names its size: both models, the live one alone, or Whisper alone in the window", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:voice:recognizer", { where: "helper" });
  bridge.answer("inf:voice:status", { modelReady: false, firstUse: true });
  bridge.answer("inf:voice:mic-access", { access: "granted" });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => useShellStore.getState().voicePlace).toBe("helper");
  const shows = (words: string) =>
    expect.poll(() => document.body.innerText.includes(words)).toBe(true);
  useShellStore.setState({ voiceNotice: { kind: "consent", asks: "dictation" } });
  await shows("Voice needs a one-time model download (about 2.3 GB).");
  useShellStore.setState({ voiceNotice: { kind: "consent", asks: "live-words" } });
  await shows("That takes one more download (about 0.7 GB).");
  useShellStore.setState({
    voicePlace: "window",
    voiceNotice: { kind: "consent", asks: "dictation" },
  });
  await shows("(about 1.6 GB)");
});
