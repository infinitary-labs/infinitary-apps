import { z } from "zod";
import { outsideDueSchema } from "./savedOutsideData.ts";

/** The contract change a computer lists once it answers the order. */
export const SET_ASIDE_WORDS_CHANGE = "set-aside-words";

/** The contract change a computer lists once it reads the order's `left` (`left-claude-words.md`). */
export const LEFT_CLAUDE_WORDS_CHANGE = "left-claude-words";

/**
 * A conversation of a task that ran on more than one computer, by the Claude
 * client's session id. The task's folder goes with it to the next computer
 * and the client's own files stay.
 */
export const leftConversationSchema = z.object({
  task: z.string().min(1).max(128),
  session: z.string().min(1).max(128),
  /** When it last ran, in milliseconds: a task back on a computer can open the one it left there again. */
  ranAt: z.number(),
});
export type MovedConversation = z.infer<typeof leftConversationSchema>;

/**
 * The order the home sends a computer that runs work about the words from
 * outside in what a move or join set aside there: its task folders, a first
 * mate's own record and the Claude client's files for both
 * (`set-aside-words.md`; docs/task-retention.md, "Words from outside"):
 * replace what is due in them by the same rule as a conversation's own
 * (`inf:session:delete-outside`), and answer the tasks whose set-aside
 * copies changed, and `firstmate` for a first mate's. For what was set aside
 * it names no task: the computer reads every folder it has, since the home's
 * record does not say what went aside there. What tasks that moved left in
 * the Claude client's files has no folder there to tell it by, so `left`
 * names those conversations, those that never were there among them: the
 * record names a computer as it was known then, which a first mate's move or
 * a new join changes.
 */
export const SET_ASIDE_WORDS_ORDER = "inf:computer:set-aside-words";
export const setAsideWordsOrders = {
  [SET_ASIDE_WORDS_ORDER]: {
    effect: "change",
    request: z.tuple([
      outsideDueSchema.extend({ left: z.array(leftConversationSchema).optional() }),
    ]),
    response: z.object({ tasks: z.array(z.string().min(1).max(128)) }),
  },
} as const;
