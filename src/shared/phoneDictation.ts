import { z } from "zod";
import { recognizerFailureSchema, VOICE_CLIP_MAX_SAMPLES } from "./voice";

/**
 * Words the first mate's computer writes from speech a phone heard
 * (docs/composer.md, "Words spoken on a phone").
 */
export const phoneDictationViewSchema = z.object({
  /** Whether this computer writes a phone's words now. */
  offered: z.boolean(),
  /** Why it does not: its Dictation switch is off, or it has no speech helper that runs without a window. */
  why: z.enum(["off", "unable"]).optional(),
  model: z.object({
    ready: z.boolean(),
    /** The download's share so far, 0..1, while one runs. */
    fraction: z.number().optional(),
  }),
});
export type PhoneDictationView = z.infer<typeof phoneDictationViewSchema>;

/** A recording's id, which the phone makes anew for each press of its microphone. */
export const phoneRecordingIdSchema = z.string().min(1).max(64);

/** Base64 of the longest clip the speech helper takes, at two bytes a sample. */
const PIECE_CHARS_MAX = Math.ceil((VOICE_CLIP_MAX_SAMPLES * 2) / 3) * 4;

export const phoneDictationPieceSchema = z
  .object({
    recording: phoneRecordingIdSchema,
    /** Its place in the recording, from 0. */
    piece: z.number().int().nonnegative(),
    /** The lowest piece the phone still has no words for: the words before it are forgotten here. */
    from: z.number().int().nonnegative(),
    /** 16 kHz 16-bit mono as base64; in memory alone, never saved or logged. */
    pcm: z.string().max(PIECE_CHARS_MAX),
  })
  .refine(
    (sent) => sent.from <= sent.piece,
    // i18n-exempt: a phone app's own mistake, never shown
    "A piece comes at or after the first one without words.",
  );
export type PhoneDictationPiece = z.infer<typeof phoneDictationPieceSchema>;

export const phoneDictationFailureSchema = z.enum([
  ...recognizerFailureSchema.options,
  "off",
  "unable",
  /** The speech model could not be downloaded. */
  "download",
  /** This computer already holds as much unwritten sound as it takes from one phone. */
  "full",
  /** The phone ended the recording, or already has this piece's words. */
  "ended",
  "failed",
]);
export type PhoneDictationFailure = z.infer<typeof phoneDictationFailureSchema>;

export const phoneDictationAnswerSchema = z.discriminatedUnion("state", [
  /** Empty words are a piece nobody spoke in. */
  z.object({ state: z.literal("words"), words: z.string() }),
  z.object({ state: z.literal("failed"), why: phoneDictationFailureSchema }),
]);
export type PhoneDictationAnswer = z.infer<typeof phoneDictationAnswerSchema>;
