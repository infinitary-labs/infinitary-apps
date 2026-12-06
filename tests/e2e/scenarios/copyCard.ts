import { COPY_CARD_BODY, COPY_CARD_TITLE } from "../../fixtures/cardCopy";
import type { Scenario } from "../mockProvider";

/**
 * Marker prompt (a ready-to-send email on a card, `tests/e2e/card-copy.spec.ts`): the mock
 * crewmate finishes its work with the note in `tests/fixtures/cardCopy.ts`, holding an email for
 * the captain to send.
 */
export const COPY_PROMPT_MARKER = "draft the delay email";

export const copyCard: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream || !latestUserTail.includes(COPY_PROMPT_MARKER)) return;
    if (hasToolResults) return { text: "done" };
    return {
      calls: [
        {
          name: "emit_card",
          args: { id: "delay-email", title: COPY_CARD_TITLE, body: COPY_CARD_BODY },
        },
      ],
    };
  };
