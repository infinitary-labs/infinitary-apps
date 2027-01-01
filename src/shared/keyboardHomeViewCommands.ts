import * as m from "./i18n/messages.generated.ts";
import { type KeyboardCommand, searchWords } from "./keyboardCommandShape.ts";

/**
 * The commands of the home view's project focus and side rails, in their
 * place in `KEYBOARD_COMMANDS` (./keyboardCommands.ts), whose rule on ids
 * holds here.
 */
export const HOME_VIEW_COMMANDS = {
  // The top bar's project pill (docs/project-focus.md): its row opens with
  // focus on the pills, and focus leaves by name.
  "project-focus.open": {
    get label() {
      return m.commandProjectFocusOpen();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "p", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandProjectFocusOpenWords());
    },
  },
  "project-focus.clear": {
    get label() {
      return m.commandProjectFocusClear();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandProjectFocusClearWords());
    },
  },
  "rails.resize-left": {
    get label() {
      return m.commandRailsResizeLeft();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRailsResizeWords());
    },
  },
  "rails.resize-right": {
    get label() {
      return m.commandRailsResizeRight();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRailsResizeWords());
    },
  },
} as const satisfies Record<string, KeyboardCommand>;
