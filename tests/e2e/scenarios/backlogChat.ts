import * as m from "../../../src/shared/i18n/messages.generated";
import type { Scenario } from "../mockProvider";
import { answering } from "../providerRequest";

/**
 * A backlog task's chat (issue #1298; docs/card-threads.md, "Chat about a
 * backlog task"): the first mate answers the captain's words under the
 * task's chat card in that card's thread, with a reply alone, since the app
 * wrote the card, and starts nothing.
 */
export const BACKLOG_CHAT_TASK = "Chart the harbour";
export const BACKLOG_CHAT_QUESTION = "Should the chart cover the north channel too?";
export const BACKLOG_CHAT_ANSWER =
  "Yes: I noted the north channel for its crewmate, and the task stays in your backlog.";

export const backlogChat: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    if (!latestUserTail.includes(BACKLOG_CHAT_QUESTION)) return undefined;
    const id = latestUserTail.match(/about: card (card-task-chat-[\w-]+)/)?.[1];
    if (!id) return undefined;
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            id,
            // The card's own title, which the app wrote: a reply alone keeps it.
            title: m.cardTaskChatTitle({ title: BACKLOG_CHAT_TASK }),
            reply: BACKLOG_CHAT_ANSWER,
            ...answering(latestUserTail),
          },
        },
      ],
    };
  };
