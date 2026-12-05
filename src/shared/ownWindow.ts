import { z } from "zod";
import { updateStatusSchema } from "./update";

/**
 * Largest panel screenshot PNG that crosses the local own-window channel
 * (`own-window-capture-panel.md`), matching the card picture bound and keeping
 * each answer well inside `CONNECTION_MAX_FRAME_BYTES`.
 */
export const OWN_WINDOW_CAPTURE_MAX_BYTES = 8 * 1024 * 1024;
/** Base64 character length matching `OWN_WINDOW_CAPTURE_MAX_BYTES`. */
export const OWN_WINDOW_CAPTURE_MAX_BASE64 = Math.ceil(OWN_WINDOW_CAPTURE_MAX_BYTES / 3) * 4;
/**
 * Maximum time a split-process core waits for this computer's window to
 * photograph a panel before failing cleanly rather than hanging indefinitely.
 */
export const OWN_WINDOW_CAPTURE_LIMIT_MS = 30_000;

/**
 * What a first mate a command started asks of this computer's window
 * (docs/run.md, "The window opened beside it"): that first mate keeps the
 * settings, the records and the crew and has no desktop, so what only a
 * program in the person's own session can do - read or change what the
 * system starts at login, show the file picker over a window, photograph a
 * docked side panel - it asks of the window opened beside it, which answers
 * from its own program.
 */
export const ownWindowAskSchema = z.discriminatedUnion("kind", [
  /** Reads Start at login, or changes it first when `set` is given. */
  z.strictObject({ kind: z.literal("start-at-login"), set: z.boolean().optional() }),
  /** The file picker, for a page of a task's browser the captain holds. */
  z.strictObject({ kind: z.literal("choose-files"), multiple: z.boolean() }),
  /**
   * Photographs one docked side panel (or its out-of-sight draft) in one token
   * theme (`own-window-capture-panel.md`).
   */
  z.strictObject({
    kind: z.literal("capture-panel"),
    panelId: z.string().min(1).max(128),
    theme: z.enum(["dark", "light"]),
  }),
  /**
   * This computer's own update, asked from a paired view (`home-update.md`):
   * only a program in the person's session replaces the copy on a Mac, so
   * the window reads it, starts it for `from` (the view's name), or lets it go.
   */
  z.strictObject({
    kind: z.literal("update"),
    step: z.enum(["status", "install", "later"]),
    from: z.string().min(1).max(200).optional(),
    /** Install with Update now, after a save let the update go (`update-save-limit.md`). */
    now: z.literal(true).optional(),
  }),
]);
export type OwnWindowAsk = z.infer<typeof ownWindowAskSchema>;

export const ownWindowPanelCaptureSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("captured"),
    data: z.string().min(1).max(OWN_WINDOW_CAPTURE_MAX_BASE64),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  z.strictObject({ kind: z.literal("not-on-screen") }),
  z.strictObject({ kind: z.literal("no-window") }),
]);
export type OwnWindowPanelCapture = z.infer<typeof ownWindowPanelCaptureSchema>;

export const ownWindowAnswerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start-at-login"), enabled: z.boolean() }),
  z.strictObject({ kind: z.literal("choose-files"), paths: z.array(z.string().min(1)) }),
  z.strictObject({ kind: z.literal("capture-panel"), result: ownWindowPanelCaptureSchema }),
  /** The window's own update status, after the step it was asked. */
  z.strictObject({ kind: z.literal("update"), status: updateStatusSchema }),
  /** The window could not do it; `message` says why in plain words. */
  z.strictObject({ kind: z.literal("failed"), message: z.string().min(1).max(400) }),
]);
export type OwnWindowAnswer = z.infer<typeof ownWindowAnswerSchema>;

/** One ask on its way to the window (`inf:own-window:ask`); the answer names its id. */
export const ownWindowAskedSchema = z.strictObject({
  id: z.string().min(1).max(64),
  ask: ownWindowAskSchema,
});
export type OwnWindowAsked = z.infer<typeof ownWindowAskedSchema>;

/** A paired view started this computer's own update: the window says so and follows it (`inf:update:asked`). */
export const updateAskedSchema = z.strictObject({ from: z.string().min(1).max(200) });
export type UpdateAsked = z.infer<typeof updateAskedSchema>;

/** Show in Dock as the first mate keeps it, for this computer's window to apply (`inf:presence:dock`). */
export const dockPresenceSchema = z.strictObject({ showInDock: z.boolean() });

export const OWN_WINDOW_WORDS = {
  /** Something asked of the window while none is open beside a first mate a command started. */
  noWindow: "Infinitary's window is not open on this computer. Open it, then try again.",
  noWindowForLogin:
    "Start at login is this computer's own setting, and only Infinitary's window can read or change it. Open Infinitary on this computer, then ask again.",
  /** Panel capture when no desktop window is open on this computer (disconnected or all windows closed). */
  // i18n-exempt: capture_panel tool answer served only to the crewmate's model
  noWindowForCapture:
    "Infinitary's desktop window is not open on this computer, so no window can photograph the panel; open Infinitary's window here and try again",
  windowLeft:
    "Infinitary's window on this computer closed before it answered. Open it, then try again.",
  /** Panel capture when the desktop window closed while photographing the panel. */
  // i18n-exempt: capture_panel tool answer served only to the crewmate's model
  windowLeftForCapture:
    "Infinitary's desktop window on this computer closed before it finished photographing the panel; open it again and try again",
  /** Panel capture when the connected local desktop predates `own-window-capture-panel`. */
  // i18n-exempt: capture_panel tool answer served only to the crewmate's model
  captureUnsupported:
    "Infinitary's desktop window on this computer is an older version that cannot photograph panels for this run; reopen it from the updated app and try again",
  /** Panel capture when the desktop window did not answer within `OWN_WINDOW_CAPTURE_LIMIT_MS`. */
  // i18n-exempt: capture_panel tool answer served only to the crewmate's model
  captureTimedOut:
    "Infinitary's desktop window on this computer did not answer the panel capture in time; check that the window is responsive and try again",
  /** Panel capture when the rendered PNG exceeds `OWN_WINDOW_CAPTURE_MAX_BYTES`. */
  // i18n-exempt: capture_panel tool answer served only to the crewmate's model
  captureTooLarge:
    "the photographed panel exceeded the 8 MB capture transfer limit; reduce the panel height or content and try again",
  /** Panel capture when the desktop window returned invalid or mismatched PNG bytes. */
  // i18n-exempt: capture_panel tool answer served only to the crewmate's model
  captureInvalid:
    "Infinitary's desktop window returned an invalid or mismatched panel PNG; try capturing again",
} as const;
