import {
  currentLanguage,
  currentTimeFormat,
  onLanguageChange,
  onTimeFormatChange,
} from "@shared/i18n/current";
import { useSyncExternalStore } from "react";
import { App } from "./App";

function onChange(listener: () => void): () => void {
  const offLanguage = onLanguageChange(listener);
  const offTimeFormat = onTimeFormatChange(listener);
  return () => {
    offLanguage();
    offTimeFormat();
  };
}

const drawnWith = () => `${currentLanguage()} ${currentTimeFormat() ?? "computer"}`;

/**
 * The window, drawn in the language the page speaks and the clock it writes
 * times on (docs/i18n.md, "The language choice", "Dates and times"). A word
 * or a time is worded when it is drawn, so a change of language or of time
 * format draws the whole window again from the start: every word, every time
 * and every frame's document follow, while what the shell store holds - the
 * open view, the cards, the board - stays. The language picker that made the
 * change takes its focus back itself (`notePickerChange`).
 */
export function LanguageRoot() {
  const drawn = useSyncExternalStore(onChange, drawnWith);
  return <App key={drawn} />;
}
