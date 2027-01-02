import { z } from "zod";
import {
  phoneDictationAnswerSchema,
  phoneDictationPieceSchema,
  phoneDictationViewSchema,
  phoneRecordingIdSchema,
} from "../phoneDictation";
import { type ChannelDeclaration, okSchema } from "./common";

/** Words the first mate's computer writes from a paired phone's speech (docs/composer.md, "Words spoken on a phone"). */
export const phoneDictationChannels = {
  /** Whether this computer can, and its speech model; each change is a push named `inf:phone-dictation`. */
  "inf:phone-dictation:get": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: phoneDictationViewSchema,
  },
  /** The phone's microphone opened: the model downloads if it is missing and loads while the person speaks. */
  "inf:phone-dictation:start": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: phoneDictationViewSchema,
  },
  /** One piece of a recording, answered once its words are written; sent again, it is answered with the same words. */
  "inf:phone-dictation:piece": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([phoneDictationPieceSchema]),
    response: phoneDictationAnswerSchema,
  },
  /** The phone has the recording's words or wants none: its sound and words are forgotten. */
  "inf:phone-dictation:end": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([phoneRecordingIdSchema]),
    response: okSchema,
  },
} as const satisfies Record<string, ChannelDeclaration>;
