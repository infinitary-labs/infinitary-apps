import { z } from "zod";
import { dshSessionViewSchema } from "../dshSessions";
import type { ChannelDeclaration } from "./common";

/** DeepSeek Harness sessions: what the DSH runtime has open on this computer right now. */
export const dshChannels = {
  "inf:dsh:sessions": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: z.array(dshSessionViewSchema),
  },
} as const satisfies Record<string, ChannelDeclaration>;
