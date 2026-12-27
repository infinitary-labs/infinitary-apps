import type { Card } from "@shared/cards";
import {
  checkYesCovers,
  validationScenarioSchema,
  validationScopeWords,
} from "@shared/liveValidation";
import type { TaskRecord } from "../storage/taskRecords";

export function cardOfferConsents(
  card: Card,
  delivery: TaskRecord["delivery"] | undefined,
): NonNullable<Card["consents"]> {
  const actions = new Set(card.actions.map((action) => action.id));
  const allowances = (delivery?.allowanceOffers ?? [])
    .filter(
      (item) => item.card === card.id && item.offer === card.offerId && actions.has(item.action),
    )
    .map((item) => ({
      kind: "allowance" as const,
      action: item.action,
      covers: item.covers,
      runsOneStoppedCall: Boolean(item.gate),
    }));
  const validation = (delivery?.liveValidation?.permissions ?? []).flatMap((item) => {
    const decision = item.decision;
    if (
      item.state !== "requested" ||
      !decision ||
      decision.card !== card.id ||
      decision.offer !== card.offerId ||
      !actions.has(decision.action) ||
      !validationScenarioSchema.safeParse(item.scenario).success
    )
      return [];
    return [
      {
        kind: item.request.kind,
        action: decision.action,
        covers:
          item.request.kind === "check"
            ? checkYesCovers(item.scenario)
            : validationScopeWords(item),
        runsOneStoppedCall: false,
      },
    ];
  });
  return [...allowances, ...validation];
}
