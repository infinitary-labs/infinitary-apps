import type { BrowserWindow } from "electron";
import { pushWindows } from "../windows";
import type { SpeechController } from "./speechController";

export function speakFromWindow(
  speech: SpeechController,
  owner: BrowserWindow | null,
  text: string,
) {
  return owner && pushWindows().includes(owner) ? speech.speak(owner, text) : "unavailable";
}
