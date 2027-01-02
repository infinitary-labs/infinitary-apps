import { z } from "zod";
import { placedTaskIdSchema } from "./workIdentity";

/** The contract change's name (`src/shared/contract-changes/computer-use-elsewhere.md`). */
export const COMPUTER_USE_ELSEWHERE_CHANGE = "computer-use-elsewhere";

/**
 * The orders a home asks a computer that runs its work about computer use
 * there (docs/computer-use.md, "On a computer that runs work"). Everything
 * else about it stays that computer's own.
 */
export const computerUseOrders = {
  /** Whether the home's organization turned computer use off, which applies beside that computer's own policy. */
  "inf:computer-use:policy": {
    effect: "change",
    request: z.tuple([z.object({ disabled: z.boolean() })]),
    response: z.object({ ok: z.literal(true) }),
  },
  /** Ends computer use for one task at once; answers whether the task was using an app. */
  "inf:computer-use:stop": {
    effect: "change",
    request: z.tuple([z.object({ task: placedTaskIdSchema })]),
    response: z.object({ stopped: z.boolean() }),
  },
} as const satisfies Record<
  `inf:computer-use:${string}`,
  { effect: "read" | "change"; request: z.ZodType; response: z.ZodType }
>;

export type ComputerUseOrderChannel = keyof typeof computerUseOrders;
export const COMPUTER_USE_ORDER_CHANNELS = Object.keys(
  computerUseOrders,
) as ComputerUseOrderChannel[];

export function isComputerUseOrderChannel(channel: string): channel is ComputerUseOrderChannel {
  return Object.hasOwn(computerUseOrders, channel);
}
