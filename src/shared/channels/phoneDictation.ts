import { z } from "zod";
import {
  phoneDictationAnswerSchema,
  phoneDictationPieceSchema,
  phoneDictationViewSchema,
} from "../phoneDictation";
import type { ChannelDeclaration } from "./common";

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
  /** One piece of a recording, answered with its words once they are written; nothing of it is kept here. */
  "inf:phone-dictation:piece": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([phoneDictationPieceSchema]),
    response: phoneDictationAnswerSchema,
  },
} as const satisfies Record<string, ChannelDeclaration>;
