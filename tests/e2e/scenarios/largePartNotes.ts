import { POINTED_AT } from "@shared/cardNotes";
import { LARGE_PART_BODY, LARGE_PART_TITLE } from "../../fixtures/cardLargePart";
import type { Scenario } from "../mockProvider";
import { providerMessages } from "../providerRequest";

export const LARGE_PART_PROMPT = "Show the seating plan for the hall";
export const LARGE_PART_END = "Withdraw the seating plan card";

/**
 * The first mate shows the seating plan and withdraws its card on the journey's ask; `readings`
 * collects each served turn that carried a note.
 */
export function largePartNotes(readings: string[]): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
      if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
      const served =
        providerMessages(body)
          .filter((message) => message.role === "user")
          .at(-1)?.text ?? "";
      if (served.includes(`${POINTED_AT}:`)) {
        readings.push(served);
        return undefined;
      }
      if (latestUserTail.includes(LARGE_PART_END))
        return { calls: [{ name: "close_card", args: { card_id: "card-fm-seating-plan" } }] };
      if (latestUserTail.includes(LARGE_PART_PROMPT))
        return {
          calls: [
            {
              name: "emit_card",
              args: {
                id: "seating-plan",
                title: LARGE_PART_TITLE,
                body: LARGE_PART_BODY,
                actions: [],
              },
            },
          ],
        };
      return undefined;
    };
}
