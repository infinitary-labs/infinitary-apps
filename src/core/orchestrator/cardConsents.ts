import type { Card } from "@shared/cards";
import {
  checkYesCovers,
  validationPermissionSchema,
  validationScopeWords,
} from "@shared/liveValidation";
import type { TaskRecord } from "../storage/taskRecords";

export function cardOfferConsents(
  card: Card,
  delivery: TaskRecord["delivery"] | undefined,
): Card["consents"] {
  if (
    card.actions.some((action) => action.effect?.kind === "request_write") ||
    (delivery?.writeAsks ?? []).some(
      (ask) =>
        ask.sentAt === undefined &&
        (ask.card === card.id ||
          (ask.kind === "integration" &&
            ask.card === undefined &&
            card.id === `integration-ask-${ask.id}`)),
    )
  )
    return undefined;
  const actions = new Set(card.actions.map((action) => action.id));
  const allowanceOffers = (delivery?.allowanceOffers ?? []).filter(
    (item) => item.card === card.id && item.offer === card.offerId && actions.has(item.action),
  );
  if (allowanceOffers.some((item) => item.when?.length)) return undefined;
  const allowances = allowanceOffers.map((item) => ({
    kind: "allowance" as const,
    action: item.action,
    covers: item.covers,
    runsOneStoppedCall: Boolean(item.gate),
  }));
  const validation: NonNullable<Card["consents"]> = [];
  for (const item of delivery?.liveValidation?.permissions ?? []) {
    const decision = item.decision;
    if (
      item.state !== "requested" ||
      !decision ||
      decision.card !== card.id ||
      decision.offer !== card.offerId ||
      !actions.has(decision.action)
    )
      continue;
    const parsed = validationPermissionSchema.safeParse(item);
    if (!parsed.success) return undefined;
    const permission = parsed.data;
    validation.push({
      kind: permission.request.kind,
      action: decision.action,
      covers:
        permission.request.kind === "check"
          ? checkYesCovers(permission.scenario)
          : validationScopeWords(permission),
      runsOneStoppedCall: false,
    });
  }
  return [...allowances, ...validation];
}
