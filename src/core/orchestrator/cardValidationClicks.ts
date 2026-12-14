/**
 * The card click door's validation rules (docs/delivery-rigor.md, "One
 * decision is one card offer"): whether a validation question still holds a
 * card on any offer the card can be answered on, and what the door records
 * when a decision reaches a binder for an offer that no longer stands. The
 * door throws the refusal itself, in the error the window already speaks.
 */
import type { Card } from "@shared/cards";
import type { TaskRecord } from "../storage/taskRecords";
import type { StaleValidationDecisionError } from "../tasks/liveValidation";
import type { CrewCore } from "./crewCore";
import { SUPERVISOR_STEER } from "./crewRuntime";

type Delivery = TaskRecord["delivery"];

/**
 * Whether any task's ask still names this card on one of the offers it can
 * be answered on - the shown one, the saved one, or the one the click
 * carries. Such a click is a validation answer in shape only: it must not
 * resolve the card by id, which would close the live ask unheard.
 */
export function validationAskHoldsCard(
  cardId: string,
  offers: { shown?: string; saved?: string; clicked?: string },
  deliveries: (Delivery | undefined)[],
): boolean {
  const askedOn = (offer: string | undefined) =>
    offer !== undefined &&
    deliveries.some((delivery) =>
      delivery?.liveValidation?.permissions.some(
        (item) => item.decision?.card === cardId && item.decision.offer === offer,
      ),
    );
  return askedOn(offers.shown) || askedOn(offers.saved) || askedOn(offers.clicked);
}

/**
 * Whether a distinct live question waits on the saved offer while another
 * offer is on stage. The authoring boundary lets one card carry two asked
 * offers only when the shown ask can no longer land an answer - a moved
 * version, a lost clearance, a changed scenario - so any closing choice
 * made from the shown offer while this waits would resolve the card by id
 * and close the live replacement unheard. The click door refuses the
 * choice and brings the replacement to the stage instead.
 */
export function replacementAwaitsBehind(
  cardId: string,
  offers: { shown?: string; saved?: string },
  deliveries: (Delivery | undefined)[],
): boolean {
  const saved = offers.saved;
  if (saved === undefined || saved === offers.shown) return false;
  return deliveries.some((delivery) =>
    delivery?.liveValidation?.permissions.some(
      (item) =>
        item.state === "requested" &&
        item.decision?.card === cardId &&
        item.decision.offer === saved,
    ),
  );
}

/**
 * The door's refusal of a stale click: the ask retires to a note on the
 * offer the click was made on alone, and the author gets the app's own
 * notice (INF-765): the captain's click was refused, so it is neither their
 * answer nor the first mate's steer, and it reopens no cap either would.
 * The caller throws its own refusal error after this returns.
 */
export function recordStaleValidationRefusal(
  core: CrewCore,
  card: Card,
  error: StaleValidationDecisionError,
): void {
  if (!card.taskId || !card.offerId) throw error;
  core.options.tasks.delivery.expireValidationDecision(
    card.taskId,
    card.id,
    card.offerId,
    error.message,
  );
  if (core.cards.get(card.id)?.offerId === card.offerId)
    core.cards.put({
      ...card,
      actions: [],
      title: "This validation question needs a new answer",
      body: `<p>This question changed, so I accepted no answer.</p><p>The crewmate must ask about the current validation facts.</p>${card.body}`,
    });
  core.cards.showOpenCard(card.id);
  void core.steer
    .steerInternal(
      card.taskId,
      {
        facts: {
          kind: "validation-question-stale",
          card: card.id,
          reason: error.message,
          ...(card.author === "firstmate" ? { firstmateCard: true as const } : {}),
        },
      },
      { ...SUPERVISOR_STEER, cardId: card.id },
    )
    .catch((caught: unknown) => {
      console.warn("[crew] stale validation notice not delivered:", caught);
    });
}
