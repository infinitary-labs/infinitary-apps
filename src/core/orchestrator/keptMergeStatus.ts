import { type Said, type SaidPart, said, saidPart } from "@shared/i18n/said";
import { type KeptPullReview, reviewHolds, reviewWho } from "@shared/pullReview";
import type { MergeWait } from "../storage/taskRecords";
import type { SettleRefusal } from "../tasks/taskGraph";

/**
 * The kept merge's feed line as a fact, worded where it is
 * shown; `place` empty names the project's host in the app's words. A
 * review wait names who it waits on from the task's kept `review`, and a
 * wait on open work names the tasks its close rule's refusal (`hold`)
 * named, beside the checks when they have not passed too (#2082). A wait
 * on the captain's answer names the open question it waits on (`asked`).
 */
export function keptFeedSaid(
  wait: MergeWait,
  place: string,
  checks?: string,
  review?: KeptPullReview,
  hold?: SettleRefusal,
  asked?: string,
  exactOffer = false,
): Said {
  const where = { place: place || saidPart("projectsHost") };
  const checkedOnly = (reason: SaidPart) => said("keptExactOffer", { reason });
  const checkHold = () =>
    saidPart(checks === "red" ? "settleHoldChecksFailed" : "settleHoldChecksUnfinished");
  switch (wait) {
    case "conflict":
      return exactOffer ? checkedOnly(saidPart("settleHoldHostConflict")) : said("keptConflict");
    case "repair":
      return exactOffer ? checkedOnly(saidPart("settleHoldMoved")) : said("keptRepair");
    case "evidence":
      return said("keptEvidence");
    case "checks":
      return exactOffer
        ? checkedOnly(checkHold())
        : checks === "red"
          ? said("keptChecksFailed")
          : said("keptChecks");
    case "protected":
      return said("keptProtected", where);
    case "review": {
      const who = review && reviewHolds(review) ? reviewWho(review) : "";
      if (review?.state === "changes-requested")
        return who ? said("keptReviewChanges", { who }) : said("keptReviewChangesUnnamed");
      return who ? said("keptReview", { who }) : said("keptReviewUnnamed", where);
    }
    case "computing":
    case "transient":
    case "outcome":
      return said("keptUnclear", where);
    case "draft":
      return said("keptDraft");
    case "sign-in":
      return said("keptSignIn", where);
    case "refused":
      return exactOffer ? checkedOnly(saidPart("keptRefusedWhy")) : said("keptRefused", where);
    case "guidance":
      return said("keptGuidance");
    case "queue":
      return said("keptQueueOwn");
    case "host-queue":
      return said("keptHostQueue", where);
    case "host-removed":
      return said("keptHostRemoved", where);
    case "questions":
      return said("keptQuestions");
    case "decisions":
      return asked ? said("keptDecisionQuestion", { title: asked }) : said("keptDecisionWait");
    case "continuation":
      return said("keptContinuation");
    case "allowance":
      return said("keptAllowance");
    case "open-work": {
      const held = { hold: openWorkPart(hold) };
      if (exactOffer && (checks === "red" || checks === "pending"))
        return checkedOnly(saidPart("keptHoldWithChecks", { ...held, checks: checkHold() }));
      if (checks === "red") return said("keptOpenWorkChecksFailed", held);
      if (checks === "pending") return said("keptOpenWorkChecks", held);
      return said("keptOpenWork", held);
    }
  }
}

/** The close rule that holds a merge, by the keys of the tasks its refusal names. */
export function openWorkPart(hold: SettleRefusal | undefined): SaidPart {
  const tasks = hold?.tasks ?? [];
  const keys = tasks.map((task) => task.key).join(", ");
  if (!keys) return saidPart("keptOpenWorkUnnamed");
  return hold?.refused === "children-open"
    ? saidPart("keptOpenWorkParts", { count: tasks.length, keys })
    : saidPart("keptOpenWorkWaits", { keys });
}
