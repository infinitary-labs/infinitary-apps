import { z } from "zod";
import {
  type CommandRisk,
  commandEntry,
  isCatalogCommand,
  isPanelCommandId,
  KEYBOARD_COMMANDS,
  type PanelCommand,
} from "./keyboard";

/**
 * A window command run or listed from outside the window, by `infinitary-axi
 * window` (docs/axi-commands.md, "Infinitary from your terminal"): the same commands
 * command search lists, asked of this computer's window as a window ask
 * (`windowAsks.ts`) and answered by the shell page, which alone knows what
 * the window shows.
 */
export const windowRunAskSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("run"), command: z.string().min(1).max(128) }),
  z.strictObject({ kind: z.literal("list") }),
]);
export type WindowRunAsk = z.infer<typeof windowRunAskSchema>;

/** One ask on its way to the shell page (`inf:keyboard:run-asked`); its answer names the id. */
export const windowRunAskedSchema = z.strictObject({
  id: z.string().min(1).max(64),
  ask: windowRunAskSchema,
});
export type WindowRunAsked = z.infer<typeof windowRunAskedSchema>;

/** What a command's run came to: whether it ran, and in words why not. */
export const windowRunResultSchema = z.strictObject({
  ran: z.boolean(),
  message: z.string().max(400),
});
export type WindowRunResult = z.infer<typeof windowRunResultSchema>;

/** One command the window would run now or refuses now, as command search lists it. */
export const windowCommandRowSchema = z.strictObject({
  id: z.string().min(1).max(128),
  label: z.string().max(200),
  /** The title of the panel a panel's command is listed under. */
  panel: z.string().max(200).optional(),
  /** Why it cannot run now, in the window's words; absent when it can. */
  refusal: z.string().max(400).optional(),
});
export type WindowCommandRow = z.infer<typeof windowCommandRowSchema>;

export const windowCommandsSchema = z.strictObject({
  commands: z.array(windowCommandRowSchema).max(2000),
});
export type WindowCommands = z.infer<typeof windowCommandsSchema>;

/** The page's answer to one ask: a run's result, or the list. */
export const windowRunAnswerSchema = z.union([windowRunResultSchema, windowCommandsSchema]);
export type WindowRunAnswer = z.infer<typeof windowRunAnswerSchema>;

/** How long the main process waits for the shell page to answer one ask. */
export const WINDOW_RUN_WAIT_MS = 5_000;

// i18n-exempt: answers of `infinitary-axi window`, read in a terminal or by a script, never in the window
export const WINDOW_RUN_WORDS = {
  close: (id: string) =>
    `${id} presses or closes a card's button, which window run never does. Press a card's button with card act.`,
  edit: (id: string) =>
    `${id} edits what a person is typing, which window run never does; it needs the keys.`,
  unknown: (id: string) =>
    `${id} is not a window command. window commands lists the ones window run takes.`,
  changes: (id: string, what: string) =>
    `${id} ${what}, which window run never does. Press it in the window yourself.`,
  noPage: "Infinitary's window has no page to run it in now. Open the window, then try again.",
  noAnswer: "Infinitary's window did not answer in time, so the command may or may not have run.",
  notRun: (id: string) => `${id} could not run just now, so nothing was done. Try again.`,
  ran: "ran",
} as const;

/**
 * Commands that change saved or running state, or write a file, as soon as
 * they run, with no confirm after them: five the catalog marks navigate, and
 * `message.take-back`, which it marks close though no card closes. A command
 * from outside the window moves what the person sees, and never does these.
 * Only a card's own buttons get the words that point to `card act`.
 */
// i18n-exempt: answers of `infinitary-axi window`, read in a terminal or by a script, never in the window
const STATE_CHANGES: Readonly<Record<string, string>> = {
  "updates.now": "installs the update and restarts the app with no wait for running work",
  "updates.later": "saves that the update waits",
  "automation.pause-all": "pauses and saves every automation",
  "browser.control": "takes or hands back the control of the task's browser",
  "viewer.save-picture": "writes the open picture to a file",
  "message.take-back": "takes back the last message you sent",
};

/**
 * Why a command is not one `window run` takes, or null: only the commands
 * command search lists run from outside, and of those only the ones that
 * navigate or show, by their catalog risk, never a close or an edit. A
 * panel's command only navigates (`panelCommandEntry`). The core asks this
 * without `panels` and lets a panel's id through, since only the window
 * knows which panels it installed; the window asks it again with them, so
 * no other caller's check is relied on.
 */
export function windowRunRefusal(id: string, panels?: readonly PanelCommand[]): string | null {
  if (isPanelCommandId(id) && !panels) return null;
  const searched =
    isPanelCommandId(id) ||
    (isCatalogCommand(id) && KEYBOARD_COMMANDS[id].scope === "window" && id !== "commands.search");
  const risk: CommandRisk | undefined = searched ? commandEntry(id, panels)?.risk : undefined;
  if (risk === undefined) return WINDOW_RUN_WORDS.unknown(id);
  const changes = STATE_CHANGES[id];
  if (changes !== undefined) return WINDOW_RUN_WORDS.changes(id, changes);
  if (risk === "close") return WINDOW_RUN_WORDS.close(id);
  if (risk === "edit") return WINDOW_RUN_WORDS.edit(id);
  return null;
}
