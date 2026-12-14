import * as m from "@shared/i18n/messages.generated";
import type { MergeBehind } from "./settleCardFacts";

/** Typed refusal lets non-UI consumers retain the open card rather than accept it. */
export class CardChoiceUnavailableError extends Error {
  constructor(
    reason:
      | "not-ready"
      | "task-closed"
      | "undeclared"
      | "action-changed"
      | "merge-behind"
      | "merge-redrawn"
      | "nothing-ticked" = "not-ready",
    behind?: MergeBehind,
  ) {
    super(
      reason === "merge-behind"
        ? mergeBehindRefusal(behind)
        : reason === "merge-redrawn"
          ? "This card changed while you were reading it, so I did not merge. Read it again before you choose."
          : reason === "nothing-ticked"
            ? "Tick at least one check to accept it, or choose another option."
            : reason === "action-changed"
              ? "This action changed or still waits for other work. Read its current card before confirming."
              : reason === "undeclared"
                ? "This choice is not offered on this card. Choose one of its available options."
                : reason === "task-closed"
                  ? "This choice is not available. Its task is no longer open."
                  : "This choice is not ready. Wait for the card to return.",
    );
  }
}

/**
 * The refused click on a merge card behind its change (INF-4031): what
 * changed, and that the card now shows it, since the refusal holds or
 * redraws the card at once.
 */
function mergeBehindRefusal(behind: MergeBehind | undefined): string {
  if (behind?.why === "earlier") return m.mergeRefusedEarlier();
  if (behind?.why === "unpushed") return m.mergeRefusedUnpushed();
  if (behind?.why === "committed") return m.mergeRefusedCommitted();
  if (behind?.why === "other")
    return "Another pull request became this task's current change after this card went up, so I did not merge. The card now says so.";
  const version = behind?.current ? `, ${behind.current.slice(0, 7)},` : "";
  return `A newer version${version} was pushed after this card went up, so I did not merge. The card now shows it.`;
}
