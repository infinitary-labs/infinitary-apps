import { z } from "zod";

/**
 * The microphone a person picked for calls on this computer
 * (docs/live-voice/the-microphone.md), by the id the browser gives it here
 * and its name; null follows the computer's input.
 */
export const microphoneChoiceSchema = z.strictObject({
  id: z.string().min(1).max(1024),
  label: z.string().max(1024),
});
export type MicrophoneChoice = z.infer<typeof microphoneChoiceSchema>;
