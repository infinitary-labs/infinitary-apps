import type { Card } from "@shared/cards";
import { englishOf, type SaidPart, said, saidLine, saidPart, wordedLine } from "@shared/i18n/said";
import { SWITCH_MISS_MESSAGES } from "@shared/modelSwitch";
import {
  adviceCounts,
  isReviewAdvice,
  REVIEW_ADVICE_ACTION,
  type ReviewAdviceVerdict,
  reviewAdviceVerdictOf,
} from "@shared/reviewAdvice";
import type { EmittedAction } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import type { ReviewAdvice, ReviewAdviceRun } from "../storage/taskRecordTypes";
import { TaskService } from "../tasks/taskService";
import type { CardService } from "./cardService";
import type { CrewCore } from "./crewCore";
import { SUPERVISOR_STEER, type TaskRuntime } from "./crewRuntime";
import { carryOffer, planCardVersion } from "./planCritiques";
import { askedQuestions, drawnWithAdvice, recommendedPicksOf } from "./reviewAdviceDraw";
import { reviewedTaskOf } from "./reviewCard";
import type { PickTarget } from "./reviewModelMenu";

type Tasks = Pick<TaskService, "get" | "delivery" | "graph">;
type Cards = Pick<CardService, "get" | "put">;

const ADVICE_VERDICT_WORDS: Record<ReviewAdviceVerdict["verdict"], SaidPart> = {
  advised: saidPart("recordClosedReviewAdviceAdvised"),
  blocked: saidPart("recordClosedReviewAdviceBlocked"),
};

/** What a reviewer declares of its card, before the host adds anything. */
type PlanCardInput = Parameters<typeof planCardVersion>[0];
type FindingCardInput = Omit<PlanCardInput, "actions"> & {
  actions?: readonly (NonNullable<PlanCardInput["actions"]>[number] & {
    effect?: unknown;
    care?: unknown;
  })[];
};

/**
 * The builder an independent reviewer's card asks about, when that card is
 * one its captain may take advice on: the reviewer's own decision with one
 * default and no host effect. A first mate's card about a blocked review and
 * a merge card are none.
 */
function advisedBuilder(
  tasks: Tasks,
  reviewId: string,
  declared: FindingCardInput,
): string | undefined {
  const review = tasks.get(reviewId);
  if (review?.shape?.kind !== "review" || review.shape.kind_source !== "host:review")
    return undefined;
  const actions = declared.actions ?? [];
  if (actions.filter((action) => action.default).length !== 1) return undefined;
  if (actions.some((action) => action.effect || action.care)) return undefined;
  return review.parentId ?? undefined;
}

/** The advice kept for a card on the builder it asks about. */
export function reviewAdviceOf(
  builder: Pick<TaskRecord, "delivery"> | undefined,
  cardId: string,
): ReviewAdvice | undefined {
  return builder?.delivery?.reviewAdvice?.find((entry) => entry.cardId === cardId);
}

function writeAdvice(tasks: Tasks, builderId: string, entries: ReviewAdvice[]): void {
  tasks.delivery.recordChangeEvidence(builderId, {
    reviewAdvice: entries.length > 0 ? entries : undefined,
  });
}

/** Write a card's newest advice run. */
export function recordAdviceRun(
  tasks: Tasks,
  builderId: string,
  cardId: string,
  run: ReviewAdviceRun,
): void {
  const entries = tasks.get(builderId)?.delivery?.reviewAdvice ?? [];
  writeAdvice(
    tasks,
    builderId,
    entries.map((entry) => (entry.cardId === cardId ? { ...entry, run } : entry)),
  );
}

/**
 * A reviewer's card as it goes up, with Advise, its Advice line and what the
 * advice left on it, by the version the reviewer declared.
 */
export function withReviewAdvice<
  C extends { title: string; body: string; actions: EmittedAction[] },
>(
  tasks: Tasks,
  reviewId: string,
  cardId: string | undefined,
  declared: FindingCardInput,
  card: C,
): C {
  const builder = advisedBuilder(tasks, reviewId, declared);
  // A reviewer's own choice named like Advise keeps its place, and the card offers none.
  if (!builder || card.actions.some((action) => action.id === REVIEW_ADVICE_ACTION)) return card;
  const kept = cardId ? reviewAdviceOf(tasks.get(builder), cardId) : undefined;
  const version = planCardVersion(declared);
  return drawnWithAdvice(card, { cardId: cardId ?? "", version, run: kept?.run }, false);
}

/**
 * Keep the finding card up now and its version on the builder it asks about,
 * which the Advise press and line read. One that asks nothing any more takes
 * its advice with it, and so does each card no longer up.
 */
export function keepFindingShown(
  tasks: Tasks,
  cards: Pick<CardService, "get">,
  reviewId: string,
  cardId: string,
  declared: FindingCardInput,
): void {
  const review = tasks.get(reviewId);
  const builderId = advisedBuilder(tasks, reviewId, declared);
  const about = builderId ?? (review?.shape?.kind === "review" ? review.parentId : undefined);
  const builder = about ? tasks.get(about) : undefined;
  if (!builder) return;
  const entries = builder.delivery?.reviewAdvice ?? [];
  const known = reviewAdviceOf(builder, cardId);
  if (!builderId && !known) return;
  const others = entries.filter((entry) => entry.cardId !== cardId && cards.get(entry.cardId));
  writeAdvice(tasks, builder.id, [
    ...others,
    ...(builderId ? [{ ...known, cardId, version: planCardVersion(declared) }] : []),
  ]);
}

/**
 * End the Advise press's send-away for good: the card reached the stage, or
 * the advice never reached the reviewer, so no turn of theirs answers it.
 */
export function endAdviceAway(
  tasks: Tasks,
  card: Pick<Card, "id" | "taskId" | "author" | "reviewTaskId">,
): void {
  const builderId = reviewedTaskOf(card, tasks);
  const run = builderId ? reviewAdviceOf(tasks.get(builderId), card.id)?.run : undefined;
  if (!builderId || run?.awayAt === undefined) return;
  const { awayAt: _away, ...rest } = run;
  recordAdviceRun(tasks, builderId, card.id, rest);
}

/** Advice routed to no model names the one its session opened on, while it still runs. */
export function nameAdvisingModel(
  tasks: Tasks,
  cards: Cards,
  builderId: string,
  cardId: string,
  adviceId: string,
  model: string | undefined,
): void {
  const run = reviewAdviceOf(tasks.get(builderId), cardId)?.run;
  if (!model || run?.state !== "running" || run.adviceId !== adviceId || run.model) return;
  recordAdviceRun(tasks, builderId, cardId, { ...run, model });
  refreshFindingCard(tasks, cards, builderId, cardId);
}

/**
 * Draw a finding card's Advise button, line and unanswered advice again from
 * the record: the one host refresh after a press, a start, a verdict and a
 * close of the advice or its reviewer. Advice whose task closed with no
 * verdict did not run.
 */
export function refreshFindingCard(
  tasks: Tasks,
  cards: Cards,
  builderId: string,
  cardId: string,
): void {
  const builder = tasks.get(builderId);
  const kept = reviewAdviceOf(builder, cardId);
  if (!builder || !kept || TaskService.isClosed(builder)) return;
  const task = kept.run?.adviceId ? tasks.get(kept.run.adviceId) : undefined;
  const stopped =
    kept.run?.state === "running" && kept.run.adviceId && (!task || TaskService.isClosed(task));
  const run: ReviewAdviceRun | undefined =
    stopped && kept.run ? { ...kept.run, state: "not-run", notRun: "stopped" } : kept.run;
  if (stopped && run) recordAdviceRun(tasks, builderId, cardId, run);
  const card = cards.get(cardId);
  if (!card || reviewedTaskOf(card, tasks) !== builderId) return;
  const reviewer = card.taskId ? tasks.get(card.taskId) : undefined;
  const drawn = drawnWithAdvice(
    card as Card & { actions: (Card["actions"][number] & { advise?: true })[] },
    { ...kept, run },
    !reviewer || TaskService.isClosed(reviewer),
  );
  if (drawn.body === card.body && JSON.stringify(drawn.actions) === JSON.stringify(card.actions))
    return;
  cards.put(drawn, { revise: true });
  if (card.taskId) carryOffer(tasks, card.taskId, cardId, cards.get(cardId)?.offerId);
}

/**
 * A review-kind task closed: advice that never reported says so on its card,
 * and a reviewer's cards show the advice nobody is left to answer.
 */
export function adviceAfterClose(tasks: Tasks, cards: Cards, closed: TaskRecord): void {
  const builderId = isReviewAdvice(closed.shape)
    ? closed.parentId && tasks.get(closed.parentId)?.parentId
    : closed.shape?.kind === "review" && closed.parentId;
  const entries = builderId ? tasks.get(builderId)?.delivery?.reviewAdvice : undefined;
  for (const entry of entries ?? [])
    if (entry.run?.adviceId === closed.id || entry.run?.reviewerId === closed.id)
      refreshFindingCard(tasks, cards, builderId as string, entry.cardId);
}

/**
 * The captain's Advise press on a reviewer's own Review finding card and the
 * advice it starts (docs/delivery-rigor.md, "Advising on review findings"):
 * the press closes, approves and files nothing; the advice is a review child
 * of the reviewer whose one typed verdict goes to the reviewer once, or onto
 * the card unchanged when the review has closed.
 */
export class ReviewAdvices {
  constructor(private readonly core: CrewCore) {}

  private get tasks(): TaskService {
    return this.core.options.tasks;
  }

  /**
   * The press: records the advice as starting, sends the card off the stack,
   * writes its started line in the card's thread and on the feed, and starts
   * the advice behind it. The card comes back once (`secondReadHolds`), and
   * advice that cannot start says why on the line and brings it back at once.
   */
  press(
    card: Card,
    words: string | undefined,
    /** Where the model picked on the button's menu leads; absent for Auto. */
    picked?: Promise<PickTarget>,
  ): Record<string, never> {
    const builderId = reviewedTaskOf(card, this.tasks);
    const kept = builderId ? reviewAdviceOf(this.tasks.get(builderId), card.id) : undefined;
    if (!builderId || !card.taskId || !kept || kept.run?.state === "running") return {};
    const trimmed = words?.trim() || undefined;
    const now = this.core.now();
    const run: ReviewAdviceRun = {
      reviewerId: card.taskId,
      version: kept.version,
      state: "running",
      recommended: recommendedPicksOf(askedQuestions(card)),
      ...(trimmed ? { words: trimmed } : {}),
      awayAt: now,
      at: now,
    };
    recordAdviceRun(this.tasks, builderId, card.id, run);
    refreshFindingCard(this.tasks, this.core.cards, builderId, card.id);
    this.core.cards.sendAwayForCritique(card.id);
    const line = saidLine(
      trimmed
        ? said("cardReviewAdviceStartedWords", { words: trimmed })
        : said("cardReviewAdviceStarted"),
    );
    this.core.cards.addMessage(card.id, "host", wordedLine(line));
    this.tasks.note(builderId, line.text, {
      news: false,
      feed: true,
      data: { said: line.said, feedLine: true },
    });
    // Only a started advice records its task on the run, which its close
    // settles; a start that ends any other way leaves a run nothing settles.
    const unstarted = (why: string | SaidPart) => {
      const open = reviewAdviceOf(this.tasks.get(builderId), card.id)?.run;
      if (open?.state === "running" && !open.adviceId && open.at === now)
        this.notRun(builderId, card.id, { ...open, notRun: "failed" }, why);
    };
    const start = async (target: PickTarget | undefined) => {
      if (target && "miss" in target) {
        const { name: model, miss } = target;
        const why = saidPart(SWITCH_MISS_MESSAGES[miss]);
        this.notRun(builderId, card.id, { ...run, notRun: "picked", model, miss }, why);
        return;
      }
      await this.core.intake.commissionAdvice(card.id, {
        ...(trimmed ? { words: trimmed } : {}),
        ...(target && "named" in target ? { named: target.named } : {}),
        ...(target && "level" in target ? { level: target.level } : {}),
      });
      unstarted(saidPart("recordNoteReviewAdviceDidNotStart"));
    };
    void Promise.resolve(picked)
      .then(start)
      .catch((caught: unknown) =>
        unstarted(caught instanceof Error ? caught.message : String(caught)),
      );
    return {};
  }

  private notRun(
    builderId: string,
    cardId: string,
    run: ReviewAdviceRun,
    why: string | SaidPart,
  ): void {
    const builder = this.tasks.get(builderId);
    if (!builder || TaskService.isClosed(builder)) return;
    recordAdviceRun(this.tasks, builderId, cardId, {
      ...run,
      state: "not-run",
      why: typeof why === "string" ? why : englishOf(why),
      at: this.core.now(),
    });
    this.tasks.note(builderId, said("recordNoteReviewAdviceNotRun", { why }), { news: true });
    refreshFindingCard(this.tasks, this.core.cards, builderId, cardId);
  }

  /**
   * The captain answered a finding card, or the app did under Decide
   * automatically, while its advice still ran: nothing is left to advise on.
   */
  async answered(card: Card): Promise<void> {
    const builderId = reviewedTaskOf(card, this.tasks);
    const run = builderId ? reviewAdviceOf(this.tasks.get(builderId), card.id)?.run : undefined;
    const advice = run?.adviceId ? this.tasks.get(run.adviceId) : undefined;
    if (run?.state !== "running" || !advice || TaskService.isClosed(advice)) return;
    await this.core.settling.closing.closeTask(advice.id, {
      status: "dropped",
      reason: "superseded",
      actor: "host",
      said: said("recordClosedReviewAdviceAnswered"),
      feed: false,
    });
  }

  /**
   * The advice reported: its typed verdict is its only answer. The counts go
   * on the builder's record and the card's line, the advice goes to the
   * reviewer once, and the advice closes. With the review closed, the card
   * shows it unchanged and comes back at once. No verdict, or a blocked one,
   * did not run.
   */
  async settle(task: TaskRuntime, result: unknown): Promise<void> {
    const advice = this.tasks.get(task.id);
    if (!advice || !isReviewAdvice(advice.shape)) return;
    const verdict = reviewAdviceVerdictOf(result);
    const reviewer = advice.parentId ? this.tasks.get(advice.parentId) : undefined;
    const builder = reviewer?.parentId ? this.tasks.get(reviewer.parentId) : undefined;
    const kept = builder?.delivery?.reviewAdvice?.find((entry) => entry.run?.adviceId === task.id);
    if (reviewer && builder && kept?.run && !TaskService.isClosed(builder))
      this.record(task, builder, reviewer, { ...kept, run: kept.run }, verdict);
    await this.core.settling.closing
      .closeTask(advice.id, {
        status: "done",
        reason: "finished",
        actor: "host",
        said: said("recordClosedReviewAdvice", {
          verdict: verdict
            ? ADVICE_VERDICT_WORDS[verdict.verdict]
            : saidPart("recordClosedReviewPlanNoVerdict"),
        }),
        feed: false,
      })
      .catch((caught: unknown) => {
        const message = caught instanceof Error ? caught.message : String(caught);
        if (this.tasks.get(advice.id))
          this.tasks.note(
            advice.id,
            said("recordNoteReviewAdviceCloseFailed", { error: message }),
            { news: true, data: { closeFailed: message } },
          );
      });
  }

  private record(
    task: TaskRuntime,
    builder: TaskRecord,
    reviewer: TaskRecord,
    kept: ReviewAdvice & { run: ReviewAdviceRun },
    verdict: ReviewAdviceVerdict | undefined,
  ): void {
    const { cardId, run } = kept;
    if (!verdict || verdict.verdict === "blocked" || verdict.questions.length === 0) {
      const blocked = verdict?.verdict === "blocked";
      // i18n-exempt: an English record note
      const why = blocked
        ? verdict.blocked_reason.trim() || "it gave no reason"
        : "it reported no typed verdict";
      this.notRun(builder.id, cardId, { ...run, notRun: blocked ? "blocked" : "failed" }, why);
      return;
    }
    const counts = adviceCounts(verdict.questions, run.recommended);
    // Advice started with no model routed names the one its session ran on.
    const served = run.model ? undefined : task.session?.modelRef();
    const model = served ? (this.core.options.router?.modelLabel(served) ?? served.id) : run.model;
    const card = this.core.cards.get(cardId);
    const told = card && run.toldAt === undefined && !TaskService.isClosed(reviewer);
    const now = this.core.now();
    recordAdviceRun(this.tasks, builder.id, cardId, {
      ...run,
      ...(model ? { model } : {}),
      state: "done",
      counts,
      questions: verdict.questions,
      at: now,
      ...(told ? { toldAt: now } : {}),
    });
    this.tasks.note(
      builder.id,
      said("recordNoteReviewAdviceFinished", {
        findings: String(counts.findings),
        correct: String(counts.correct),
        picks: String(counts.picks),
        options: String(counts.options),
      }),
      { news: true },
    );
    refreshFindingCard(this.tasks, this.core.cards, builder.id, cardId);
    if (card && told) this.tellReviewer(reviewer, card, kept, model, verdict);
  }

  private tellReviewer(
    reviewer: TaskRecord,
    card: Card,
    kept: ReviewAdvice & { run: ReviewAdviceRun },
    model: string | undefined,
    verdict: ReviewAdviceVerdict,
  ): void {
    const { run } = kept;
    const wake = {
      facts: {
        kind: "review-advice" as const,
        task: { id: reviewer.id, key: reviewer.key, title: reviewer.title },
        cardId: card.id,
        earlier: kept.version !== run.version,
        questions: verdict.questions,
        ...(model ? { model } : {}),
        ...(run.words ? { words: run.words } : {}),
      },
      once: `review-advice:${run.adviceId ?? run.at}`,
    };
    void this.core.steer
      .steerInternal(reviewer.id, wake, SUPERVISOR_STEER)
      .catch((caught: unknown) => {
        console.warn("[crew] the review advice was not delivered:", caught);
        endAdviceAway(this.tasks, card);
      });
  }
}
