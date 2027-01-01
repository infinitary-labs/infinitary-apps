import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE, PLATFORM_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { messageBox, messageBoxLocator } from "./prompt";
import { recordIntoMain, stopRecording, transcribingRow } from "./transcribingRow";
import { openWindow } from "./window";

/**
 * Issue #2163 in the phone layout: hiding the foot row's key hints must not
 * hide the transcribing words in a message that holds words. A paired browser
 * has no dictation today (src/web/standIns.ts answers dictation off and no
 * recognizer), so the transcribing state is set in the store rather than
 * recorded.
 */

const PHONE = { width: 393, height: 852 };
const PAIRED: ThisMac = {
  role: "view",
  name: "Studio Mac",
  address: "localhost:47624",
  joinedAt: 0,
  contact: "in-reach",
  readOnly: null,
  heardAt: 1,
  caughtUp: 0,
};

/** The words are on the screen with nothing drawn over their middle. */
function inFront(): boolean {
  const words = document.querySelector("[data-voice-input-transcribing]");
  if (!words) return false;
  const { left, right, top, bottom, width, height } = words.getBoundingClientRect();
  if (width === 0 || left < 0 || right > PHONE.width || top < 0 || bottom > PHONE.height)
    return false;
  return words.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

test("a phone's browser says it is transcribing in the message box that holds words", async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "darwin");
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:devices:this-mac", PAIRED);
  bridge.answer("inf:browsers:notifications-here", { state: "ask" });
  await page.viewport(PHONE.width, PHONE.height);
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);

  await userEvent.fill(messageBoxLocator(), "Look at\nthe failing build");
  await expect
    .poll(() => document.querySelector("[data-voice-input-shell] [data-voice-input-foot]"))
    .not.toBeNull();
  expect(document.querySelector("[data-voice-input-hint]")).toBeNull();

  recordIntoMain();
  stopRecording();
  await expect.poll(transcribingRow).toBe(m.shellPromptTranscribing());
  await expect.poll(inFront).toBe(true);
  expect(document.querySelector("[data-voice-input-hint]")).toBeNull();
  useShellStore.setState({ transcribing: false });
  await expect.poll(transcribingRow).toBeNull();
});
