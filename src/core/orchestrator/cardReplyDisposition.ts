import type { Card, CardMessage, CardMutation } from "@shared/cards";
import type { CrewResponse } from "@shared/crewResponses";
import type { PutOffUntil } from "@shared/putOff";
import { appTool } from "../axi/appToolWords";
import { stillAsksWords } from "./captainWakes";
import { cardMutationText, heldLineWords } from "./cardMutationText";
import {
  crewmateSettleRefusal,
  firstmateSettleRefusal,
  firstmateSignOffRefusal,
  signOffRefusal,
} from "./cardSignOff";
import type { CardServiceHost, CardStack } from "./cardStackTypes";
import { waitingCardWords } from "./idleWakes";
import { type AnswerClose, stillAskingOf } from "./keepsOpen";
import type { PutOffs } from "./putOffs";

/**
 * Who is writing on a card (docs/card-threads.md, "Shared cards"): the
 * first mate, or a crewmate by its task. The host passes the caller it
 * authenticated, never one an agent named.
 */
export type CardCaller = { actor: "firstmate" } | { actor: "crewmate"; taskId: string };

/** A crewmate's line in a card's thread, as the `reply` output carries it. */
export type CardThreadReplyInput = {
  cardId: string;
  text: string;
  interim?: boolean;
  answersMessage?: number;
  /** The crewmate judged the captain's message says they are done (INF-2845). */
  signsOff?: boolean;
  /** What the crewmate judged the captain's message decided, ending the card (#454). */
  settles?: string;
  /** When the captain's message asked to see the card again, putting it off until then (INF-13176). */
  putsOff?: PutOffUntil;
  operationId?: string;
  response?: CrewResponse;
  /**
   * What a write on someone else's card sent beside its words: the parts of
   * the card it would change, and its answer mark. The line carries neither,
   * so its result names them in `leftOut`.
   */
  sent?: { changes: string[]; answering: boolean };
};

/** The thread reply paths that can sign off, settle or put off a card. */
export abstract class CardReplyDisposition {
  protected abstract readonly host: CardServiceHost;
  protected abstract readonly stack: CardStack;
  protected abstract readonly putOffs: Pick<PutOffs, "check" | "keep">;

  abstract firstmateAnswers(card: Card): boolean;
  abstract endedQuestion(cardId: string): CardMessage | undefined;
  abstract threadsAwaitingAuthor(taskId: string): { id: string; title: string }[];
  protected abstract signOff(id: string, by?: "crewmate" | "firstmate"): AnswerClose;
  protected abstract settle(id: string, reason: string, by?: "crewmate" | "firstmate"): AnswerClose;
  protected abstract putOff(card: Card, until: PutOffUntil, by: "crewmate" | "firstmate"): string;
  protected abstract waitingOn(id: string): number | undefined;
  protected abstract putOffRefused(
    caller: CardCaller,
    card: Card | undefined,
    input: Pick<CardThreadReplyInput, "answersMessage" | "interim" | "settles" | "signsOff">,
    until: PutOffUntil,
  ): string | { until: PutOffUntil };
  abstract consentOn(card: Card): boolean;
  abstract replyAs(caller: CardCaller, input: CardThreadReplyInput): CardMutation;

  /**
   * A crewmate's line in a card's thread (the `reply` output, contract
   * v4.1): prose only, and never a second card. On its own card it writes
   * as the author; on anyone else's card - another task's, the first
   * mate's, a required action - it writes with its name on the line
   * (`replyAs`, docs/card-threads.md "Shared cards"). Either way it ends a
   * captain question only by naming it. Refusals are tool text and write
   * nothing.
   */
  replyFromCrewmate(taskId: string, input: CardThreadReplyInput): string {
    const id = input.cardId.trim();
    if (!id) return "reply needs card_id: the id of the card whose thread you write in.";
    const card = this.stack.cards.get(id) ?? this.host.cardStore.get(id);
    if (!card) {
      return `Unknown card "${id}". Read the card's id again; a reply names a card on the record.`;
    }
    const caller: CardCaller = { actor: "crewmate", taskId };
    if (input.putsOff !== undefined) return this.putOffFromCrewmate(taskId, input, input.putsOff);
    const signsOff = input.signsOff === true;
    const settles = input.settles;
    if (settles !== undefined) {
      const shown = this.stack.cards.get(id);
      const refusal = crewmateSettleRefusal({
        taskId,
        card: shown,
        record: this.host.tasks.get(taskId),
        answersMessage: input.answersMessage,
        interim: input.interim === true,
        waitingOn: this.waitingOn(id),
        reason: settles,
        signsOff,
        consent: shown ? this.consentOn(shown) : false,
      });
      // i18n-exempt: the crewmate's tool answer, served only to a model
      if (refusal) return `Nothing was written: ${refusal}`;
    } else if (signsOff) {
      const refusal = signOffRefusal({
        taskId,
        card: this.stack.cards.get(id),
        record: this.host.tasks.get(taskId),
        answersMessage: input.answersMessage,
        interim: input.interim === true,
        waitingOn: this.host.cardStore.awaitingAuthor(id)
          ? this.host.cardStore.newestCaptainMessage(id)?.id
          : undefined,
      });
      if (refusal) return `Nothing was written: ${refusal}`;
    }
    const own =
      (this.stack.cards.has(id) || this.stack.ended.has(id)) &&
      answersFor(card, caller, (other) => this.firstmateAnswers(other));
    const mutation = this.replyAs(caller, input);
    if (!own || mutation.effect !== "reply-only" || mutation.alreadyAnswered || mutation.repeated) {
      return cardMutationText(mutation);
    }
    const question = this.host.cardStore.awaitingAuthor(id)
      ? this.host.cardStore.newestCaptainMessage(id)
      : this.endedQuestion(id);
    const held = heldLineWords(mutation);
    if (input.interim === true && question) {
      return `Posted in the thread on "${card.title}" (${id}); the captain's message ${question.id} still waits for your answer when the work is done, in a line naming it in answers_message.${held}`;
    }
    const replied = `Replied in the thread on "${card.title}" (${id}).`;
    if (settles !== undefined && mutation.answered === input.answersMessage) {
      const shown = this.stack.cards.get(id);
      const closed = this.settle(id, settles);
      // i18n-exempt: the crewmate's tool answer, served only to a model
      const left = this.stack.ended.has(id)
        ? "its choices are gone, and since the captain had seen it, it stays on their screen marked settled by their reply until they close it"
        : "its choices are gone and it left the stack";
      // i18n-exempt: the crewmate's tool answer, served only to a model
      const settled = `${replied} It answers the captain's message ${mutation.answered} and settles the card: ${left}; their message is kept as its answer.`;
      const waiting = stillAskingOf(closed);
      // i18n-exempt: the crewmate's tool answer, served only to a model
      if (waiting)
        return `${settled} The first mate hears their words and your line. ${stillAsksWords(waiting)}`;
      if (closed) {
        // i18n-exempt: the crewmate's tool answer, served only to a model
        return `${settled} Your task closes as answered, and the first mate hears their words and your line. End your turn.`;
      }
      // i18n-exempt: the crewmate's tool answer, served only to a model
      return shown?.continues === true || shown?.answering !== true
        ? `${settled} Go on with the work their reply decided, then report.`
        : `${settled} Your task stays open; report when your work is done.`;
    }
    if (signsOff && mutation.answered === input.answersMessage) {
      const closed = this.signOff(id);
      // i18n-exempt: the crewmate's tool answer, served only to a model
      const left = this.stack.ended.has(id)
        ? "the card is read, and since the captain had seen it, it stays on their screen marked ended until they close it,"
        : "the card left the stack as read";
      const signed = `${replied} It answers the captain's message ${mutation.answered} and signs the answer off: ${left}`;
      const waiting = stillAskingOf(closed);
      if (waiting) return `${signed}. ${stillAsksWords(waiting)}`;
      return closed
        ? `${signed} and your task closes as answered, so nothing more is owed. End your turn.`
        : `${signed}, but your task stays open; report when your work is done.`;
    }
    const answered =
      mutation.answered !== undefined
        ? ` It answers the captain's message ${mutation.answered}.`
        : question
          ? ` The captain's message ${question.id} still waits: a line answers it only by naming it in answers_message.`
          : "";
    // An answer under another card leaves the captain's reply waiting
    // (INF-990 friction 4): the receipt names the card that still waits.
    const still = this.threadsAwaitingAuthor(taskId).filter((other) => other.id !== id);
    return still.length > 0
      ? `${replied}${answered} ${stillWaitingWords(still)}${held}`
      : `${replied}${answered}${held}`;
  }

  /**
   * The first mate's line on its own card that signs it off (INF-6317 part
   * 1): the captain's words under the card said they need nothing more from
   * it. The line is written as any thread answer, then the card resolves as
   * read through the one resolution path, so each message the card is about
   * takes it as its answer - where close_card would withdraw it and leave
   * them with none. A refused mark writes nothing.
   */
  signOffFromFirstmate(
    input: Pick<CardThreadReplyInput, "cardId" | "text" | "answersMessage" | "operationId">,
  ): { text: string; mutation?: CardMutation } {
    const id = input.cardId;
    const card = this.stack.cards.get(id);
    const refusal = firstmateSignOffRefusal({
      card,
      answersMessage: input.answersMessage,
      waitingOn: this.host.cardStore.awaitingAuthor(id)
        ? this.host.cardStore.newestCaptainMessage(id)?.id
        : undefined,
    });
    // i18n-exempt: the first mate's tool answer, served only to a model
    if (refusal || !card) return { text: `Nothing was written: ${refusal}` };
    const mutation = this.replyAs({ actor: "firstmate" }, input);
    if (mutation.effect !== "reply-only" || mutation.answered !== input.answersMessage) {
      return { text: cardMutationText(mutation), mutation };
    }
    this.signOff(id, "firstmate");
    // i18n-exempt: the first mate's tool answer, served only to a model
    const left = this.stack.ended.has(id)
      ? "the card is read, and since the captain had seen it, it stays on their screen marked ended until they close it"
      : "the card left the stack as read";
    return {
      // i18n-exempt: the first mate's tool answer, served only to a model
      text: `Replied in the thread on "${card.title}" (${id}). It answers the captain's message ${mutation.answered} and signs the card off: ${left}, and each message it was shown for counts it as the answer.`,
      mutation,
    };
  }

  /**
   * The first mate's line on its own decision that the captain's reply
   * settled (#454): written as any thread answer, then the card resolves
   * as settled through the same path as a crewmate's mark (`settle`), so
   * its choices go and the captain's message is kept as its answer. A
   * refused mark writes nothing.
   */
  settleFromFirstmate(
    input: Pick<
      CardThreadReplyInput,
      "cardId" | "text" | "answersMessage" | "operationId" | "interim"
    > & {
      settles: string;
      signsOff?: boolean;
    },
  ): { text: string; mutation?: CardMutation } {
    const id = input.cardId;
    const card = this.stack.cards.get(id);
    const refusal = firstmateSettleRefusal({
      card,
      answersMessage: input.answersMessage,
      interim: input.interim === true,
      waitingOn: this.waitingOn(id),
      reason: input.settles,
      signsOff: input.signsOff === true,
      consent: card ? this.consentOn(card) : false,
    });
    // i18n-exempt: the first mate's tool answer, served only to a model
    if (refusal || !card) return { text: `Nothing was written: ${refusal}` };
    const { settles: _settles, signsOff: _signsOff, ...line } = input;
    const mutation = this.replyAs({ actor: "firstmate" }, line);
    if (mutation.effect !== "reply-only" || mutation.answered !== input.answersMessage) {
      return { text: cardMutationText(mutation), mutation };
    }
    this.settle(id, input.settles, "firstmate");
    // i18n-exempt: the first mate's tool answer, served only to a model
    const left = this.stack.ended.has(id)
      ? "its choices are gone, and since the captain had seen it, it stays on their screen marked settled by their reply until they close it"
      : "its choices are gone and it left the stack";
    return {
      // i18n-exempt: the first mate's tool answer, served only to a model
      text: `Replied in the thread on "${card.title}" (${id}). It answers the captain's message ${mutation.answered} and settles the card: ${left}, and their message is kept as its answer. Carry out what their reply decided.`,
      mutation,
    };
  }

  /**
   * A crewmate's line on its own card that puts the card off on the
   * captain's words (INF-13176 part put-off-by-reply): their message under
   * it asked to see it again later. The refusals and the moment's check
   * come first and write nothing; then the line is written as any thread
   * answer naming their message, and the card is put off as a Not until
   * click puts it off (`putOff`).
   */
  private putOffFromCrewmate(
    taskId: string,
    input: CardThreadReplyInput,
    until: PutOffUntil,
  ): string {
    const id = input.cardId.trim();
    const card = this.stack.cards.get(id);
    const refusal = this.putOffRefused({ actor: "crewmate", taskId }, card, input, until);
    // i18n-exempt: the crewmate's tool answer, served only to a model
    if (typeof refusal === "string") return `Nothing was written: ${refusal}`;
    const { putsOff: _putsOff, ...line } = input;
    const mutation = this.replyAs({ actor: "crewmate", taskId }, { ...line, cardId: id });
    if (!card || mutation.effect !== "reply-only" || mutation.answered !== input.answersMessage) {
      return cardMutationText(mutation);
    }
    const left = this.putOff(card, refusal.until, "crewmate");
    // i18n-exempt: the crewmate's tool answer, served only to a model
    return `Replied in the thread on "${card.title}" (${id}). It answers the captain's message ${mutation.answered} and puts the card off: ${left} Report what waits on the captain and end your turn; never promise to raise the card yourself.`;
  }

  /**
   * The first mate's line on its own card that puts it off on the
   * captain's words (INF-13176): the same refusals, check and put-off as a
   * crewmate's.
   */
  putOffFromFirstmate(
    input: Pick<
      CardThreadReplyInput,
      "cardId" | "text" | "answersMessage" | "operationId" | "interim"
    > & {
      putsOff: PutOffUntil;
      settles?: string;
      signsOff?: boolean;
    },
  ): { text: string; mutation?: CardMutation } {
    const id = input.cardId;
    const card = this.stack.cards.get(id);
    const refusal = this.putOffRefused({ actor: "firstmate" }, card, input, input.putsOff);
    // i18n-exempt: the first mate's tool answer, served only to a model
    if (typeof refusal === "string") return { text: `Nothing was written: ${refusal}` };
    const { putsOff: _putsOff, settles: _settles, signsOff: _signsOff, ...line } = input;
    const mutation = this.replyAs({ actor: "firstmate" }, line);
    if (!card || mutation.effect !== "reply-only" || mutation.answered !== input.answersMessage) {
      return { text: cardMutationText(mutation), mutation };
    }
    const left = this.putOff(card, refusal.until, "firstmate");
    return {
      // i18n-exempt: the first mate's tool answer, served only to a model
      text: `Replied in the thread on "${card.title}" (${id}). It answers the captain's message ${mutation.answered} and puts the card off: ${left} Never promise to raise it yourself.`,
      mutation,
    };
  }
}

/** What a receipt adds when another card's thread still waits on its author. */
function stillWaitingWords(cards: readonly { id: string; title: string }[]): string {
  return `The captain's reply under ${waitingCardWords(cards)} still waits on your answer: answer it there with ${appTool("reply")}, or in that card's ${appTool("emit_card")} revision, naming their message in answers_message.`;
}

/** Whether the caller is the one the card's thread routes the captain's replies to. */
export function answersFor(
  card: Card,
  caller: CardCaller,
  firstmateAnswers: (card: Card) => boolean,
): boolean {
  // A crewmate answers every card on its own task, as it always has
  // (INF-1273: a first mate card its task's crewmate is asked to answer).
  return caller.actor === "firstmate" ? firstmateAnswers(card) : card.taskId === caller.taskId;
}
