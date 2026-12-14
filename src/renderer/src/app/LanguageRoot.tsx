import {
  currentLanguage,
  currentTimeFormat,
  onLanguageChange,
  onTimeFormatChange,
} from "@shared/i18n/current";
import { useSyncExternalStore } from "react";
import { App } from "./App";

/**
 * The window, drawn in the language the page speaks (docs/i18n.md, "The
 * language choice"). A word is worded when it is drawn, so a change of
 * language draws the whole window again from the start: every word, every
 * time and every frame's document follow, while what the shell store holds -
 * the open view, the cards, the board - stays. The language picker that made
 * the change takes its focus back itself (`notePickerChange`).
 *
 * A change of time format draws the window's times again without starting
 * over, so a rule being edited keeps its unsaved text and the keyboard its
 * place; each frame mounts its document anew (`FrameMount`).
 */
export function LanguageRoot() {
  const language = useSyncExternalStore(onLanguageChange, currentLanguage);
  useSyncExternalStore(onTimeFormatChange, currentTimeFormat);
  return <App key={language} />;
}
