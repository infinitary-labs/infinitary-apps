import { mergeEffectOf, onStage } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import {
  isReviewMenu,
  type RequestReviewInput,
  type RequestReviewResult,
  type ReviewMenuView,
} from "@shared/reviewMenu";
import { TaskService } from "../tasks/taskService";
import type { CrewCore } from "./crewCore";
import type { MergeCardActions } from "./mergeCardActions";
import { holdsMerge } from "./settleCardFacts";

/**
 * The window's two calls for a merge card's Request review menu
 * (docs/forge.md, "Asking for a review from the merge card"): what it lists
 * and the captain's press on its last item. `CardActions` composes it.
 */
export class CardReviewMenu {
  private readonly sending = new Set<string>();

  constructor(
    private readonly core: CrewCore,
    private readonly merges: MergeCardActions,
  ) {}

  /**
   * The open merge card a press is for, with its pull request's number: a
   * card the app drew the menu on, still ready and still the task's current
   * change. Else the words the window shows.
   */
  private cardOf(
    cardId: string,
  ):
    | { taskId: string; number: number; offerId: string | undefined; head: string }
    | { refusal: string } {
    const card = this.core.cards.shown(cardId);
    const menu = card?.actions.find(isReviewMenu);
    const number = menu?.effect?.kind === "host" ? Number(menu.effect.arg) : Number.NaN;
    const associated = card?.taskId ? this.core.options.tasks.get(card.taskId) : undefined;
    const merge = card?.actions.map(mergeEffectOf).find(Boolean);
    // The menu is only ever the host's, on the merge offer of the task's own current pull request.
    if (
      !card?.taskId ||
      card.author !== "crewmate" ||
      !merge ||
      merge.review ||
      associated?.delivery?.prNumber !== number ||
      !onStage(card) ||
      card.status !== "ready" ||
      !Number.isInteger(number) ||
      !associated ||
      TaskService.isClosed(associated) ||
      !this.core.options.reviewMenu
    )
      return { refusal: m.mergeReviewCardOld() };
    // A card behind its pull request names an older version: the menu returns
    // once the card is shown again, as Merge does.
    if (holdsMerge(this.merges.mergeBehind(card, associated)))
      return { refusal: m.mergeReviewCardOld() };
    // The menu belongs to the host's record of this very offer: not retired, and at the version it showed.
    const offered = associated.delivery?.completionOffers?.find(
      (offer) => offer.cardId === card.id && offer.offerId === card.offerId,
    );
    if (!offered || offered.retired || !offered.headSha || card.offerId === undefined)
      return { refusal: m.mergeReviewCardOld() };
    return { taskId: card.taskId, number, offerId: card.offerId, head: offered.headSha };
  }

  async view(cardId: string): Promise<ReviewMenuView> {
    const found = this.cardOf(cardId);
    const gone = (refusal: string): ReviewMenuView => ({
      draft: false,
      from: "host",
      items: [],
      refusal,
    });
    if ("refusal" in found) return gone(found.refusal);
    const view = await this.core.options.reviewMenu?.view(found.taskId, found.number);
    // A pull request that moved past the offer's version offers no menu for it.
    if (!view || (view.head !== undefined && view.head !== found.head))
      return gone(m.mergeReviewCardOld());
    // The press carries back the offer and head this read belongs to.
    return { ...view, offerId: found.offerId };
  }

  /** Marks the draft ready and asks the picked people, once; the card stays up and its strip reads the new fact. */
  async request(input: RequestReviewInput): Promise<RequestReviewResult> {
    const { cardId, logins, head } = input;
    const found = this.cardOf(cardId);
    if ("refusal" in found) return { requested: [], refusal: found.refusal };
    // The press is consent for the menu it was read from, never for a later offer of the same card.
    if (found.offerId !== input.offerId || found.head !== head)
      return { requested: [], refusal: m.mergeReviewCardOld() };
    // One press at a time per task: a second press while one is on the host would ask twice.
    if (this.sending.has(found.taskId)) return { requested: [], refusal: m.mergeReviewBusy() };
    this.sending.add(found.taskId);
    try {
      const result = (await this.core.options.reviewMenu?.request(
        found.taskId,
        found.number,
        logins,
        { head, draft: input.draft },
        () => {
          const now = this.cardOf(cardId);
          return !("refusal" in now) && now.offerId === found.offerId;
        },
      )) ?? { requested: [], refusal: m.mergeReviewCardOld() };
      this.core.cards.refreshSettleFacts([found.taskId]);
      return result;
    } finally {
      this.sending.delete(found.taskId);
    }
  }
}
