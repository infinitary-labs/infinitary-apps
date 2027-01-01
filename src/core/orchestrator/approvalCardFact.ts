import { type Said, type SaidSentence, said, saidPart } from "@shared/i18n/said";
import { codeOwnerHandles, offersReviewDraft, reviewWho } from "@shared/pullReview";
import type { TaskDelivery } from "../storage/taskRecords";
import { draftApprovalWords, draftNamesChanges, draftOnlyWords } from "./draftApprovalWords";
import { currentHandoff } from "./draftHandoff";
import {
  offeredDraftReview,
  offeredPullReview,
  offeredStaleApprovals,
  owedProjectReview,
} from "./pullReviews";

type ApprovalCardFact = {
  dot: "idle" | "warn";
  draft?: true;
  label?: Said;
  value: Said;
  rest?: SaidSentence;
};

export function approvalCardFact(
  delivery: TaskDelivery | null | undefined,
  gateOn: boolean,
  own: Pick<TaskDelivery, "checks"> | undefined,
): ApprovalCardFact | undefined {
  const label = said("settleApprovalLabel");
  const handoff = currentHandoff(delivery);
  const sendOnly = handoff?.draft;
  if (sendOnly || offersReviewDraft(delivery)) {
    const kept = offeredDraftReview(delivery);
    return {
      dot: !sendOnly && draftNamesChanges(kept, own) ? "warn" : "idle",
      draft: true,
      label,
      value: sendOnly ? draftOnlyWords(handoff) : draftApprovalWords(kept, gateOn, own),
    };
  }

  const offered = offeredPullReview(delivery);
  const approval = offered?.projectRule && !gateOn ? undefined : offered;
  const stale = offeredStaleApprovals(delivery)
    ? saidPart("settleApprovalOlderCommits")
    : undefined;
  const rest = stale ? ([stale] as const) : undefined;
  if (approval) {
    const who = reviewWho(approval);
    const owners = codeOwnerHandles(approval);
    const held =
      approval.state === "changes-requested"
        ? who
          ? saidPart("settleApprovalChangesBy", { who })
          : saidPart("settleApprovalChanges")
        : who
          ? !owners
            ? saidPart("settleApprovalWaitsOn", { who })
            : owners === who
              ? saidPart("settleApprovalWaitsOnOwners", { who })
              : saidPart("settleApprovalWaitsOnSomeOwners", { who, owners })
          : saidPart("settleApprovalNoOne");
    return {
      dot: approval.state === "changes-requested" || stale ? "warn" : "idle",
      label,
      // The button then merges at once, so the strip promises no wait.
      value: approval.signInMaySkip ? said("settleApprovalSignInMaySkip", { state: held }) : held,
      ...(rest ? { rest } : {}),
    };
  }
  if (owedProjectReview(delivery, gateOn)) {
    return {
      dot: stale ? "warn" : "idle",
      label,
      value: said("settleApprovalUnread"),
      ...(rest ? { rest } : {}),
    };
  }
  if (stale) return { dot: "warn", value: stale };
}
