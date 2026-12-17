import { AUTOMATIC_EMOTE_WORDS } from "@shared/emotes";
import { inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import type { LastTurnReply } from "@shared/lastTurn";

/**
 * The Firstmate's reply line (INF-772's plan, the captain's Approve and
 * build; docs/composer.md "The last turn"): the one line the captain reads
 * beside their last message once the turn that read it ends.
 *
 * Its closing words say it, one short sentence by instruction alone (the
 * host cuts nothing it did not write), whatever else the turn did (INF-4453,
 * the captain's words: "any turn ending reply should count as the line and
 * show up"). When the turn closed with no words, the typed facts it recorded
 * where each call succeeded give the line: the latest card it showed, else
 * the app's own words, else Got it when something took effect. No words and
 * nothing took effect: no line. The answer check judges the message apart.
 */
export type ReplyFacts = {
  closing?: string;
  /** Standalone answer authored for reading and listening. */
  answer?: string;
  /** The active message named for an asynchronous follow-up. */
  answerAskId?: string;
  /** Latest shown or revised card title. */
  latest?: string;
  /** Latest app-written reply, used only when the Firstmate gave no words. */
  app?: string;
  acted?: boolean;
};

export function pendingReplyText(unresolved: boolean): string {
  return inLanguage(SOURCE_LANGUAGE, () =>
    unresolved ? `${m.cardAskNoticeTitle()}. ${m.cardAskNoticeClosing()}` : m.panelStillWorking(),
  );
}

export function replyLine(facts: ReplyFacts): string | undefined {
  const closing = facts.closing?.replace(/\s+/gu, " ").trim();
  return (
    closing || (facts.latest ?? facts.app ?? (facts.acted ? AUTOMATIC_EMOTE_WORDS.nod : undefined))
  );
}

/**
 * The authored standalone answer, or the closing words when no answer was
 * authored, with line breaks kept. The conversation shows these words when
 * they differ from the short line (docs/composer.md "The conversation").
 */
export function replyWords(facts: ReplyFacts): string | undefined {
  const words = facts.answer?.trim() || facts.closing?.trim();
  const line = replyLine(facts);
  return words && line !== undefined && words !== line ? words : undefined;
}

/** Starting work says what took effect, not just the work still to do. */
export function startedReply(title: string): string {
  return `Started: ${title}`;
}

/** A pending turn's speech notice. The window speaks it; it is not the saved line. */
export type SpokenNotice = { askId: string; text: string };

/**
 * What the turn keeps beside the newest message, and the speech notice when
 * the ask is not covered yet. Pending speech stays off the saved line: the
 * line is still the short closing words, and the window speaks the notice
 * until the answer is covered.
 */
export function keptReply(input: {
  read: readonly string[];
  problem: string | undefined;
  judged: boolean;
  facts: ReplyFacts;
  latest: string | undefined;
  deliveryOf: (askId: string) => string | undefined;
}):
  | {
      read: readonly string[];
      reply?: LastTurnReply;
      authored: boolean;
      spoken?: SpokenNotice;
    }
  | undefined {
  const { read, problem, judged, facts } = input;
  const named = facts.answerAskId;
  const latest = input.latest;
  const target = problem
    ? latest && read.includes(latest)
      ? latest
      : undefined
    : (named ?? (latest && read.includes(latest) ? latest : undefined));
  const matches = Boolean(
    target && target === latest && (read.length === 0 || read.includes(target)),
  );
  if (named && !matches && !problem) return;
  const delivery = target ? input.deliveryOf(target) : undefined;
  const pending = judged && matches && !problem && delivery !== "covered";
  const text = problem ?? replyLine(facts);
  const words = problem
    ? undefined
    : pending
      ? replyWords({ ...facts, answer: undefined })
      : (replyWords(facts) ?? facts.answer?.trim());
  const spoken =
    pending && target
      ? { askId: target, text: pendingReplyText(delivery === "unresolved") }
      : undefined;
  const authored = Boolean(
    matches && (problem || (judged && delivery === "covered" && facts.answer)),
  );
  return {
    read: !problem && named && matches ? [named] : read,
    ...(text
      ? {
          reply: problem
            ? { text, problem: true }
            : { text, eligibility: "completed" as const, ...(words ? { words } : {}) },
        }
      : {}),
    authored,
    ...(spoken ? { spoken } : {}),
  };
}
