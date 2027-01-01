/**
 * What a card's saved body quotes as the captain's own words: a standing
 * override on its status line (`SettleFacts.strip`) and their answers on its
 * Live validation section (`recordSections`). Where the words are a button's
 * label, the body keeps the card that button was on beside them, so an agent's
 * read can mark a label an unsafe data reader's words reach
 * (`servedCardQuotes`, docs/agents-reach.md, "An unsafe data reader"); the
 * captain's screens draw the words and nothing of this.
 */
import { escapeHtml, sentenceEnglish, sentenceSchema, unescapeHtml } from "./i18n/said.ts";
import { splitSettleFacts } from "./settleFacts.ts";

/**
 * Words quoted as the captain's, and the card they are from: null where no
 * card gave them, since they typed them or a direction says them, and absent
 * where the record does not say, as in a body an earlier version saved.
 */
export type QuotedWords = { words: string; card?: string | null | undefined };

/** What goes around quoted words, or nothing where they read as written. */
export type QuoteMark = (quoted: QuotedWords) => ((words: string) => string) | undefined;

/** Both facts name a card and its task, so a copy of a card that leaves the app keeps neither (`cardCopy`). */
export const WORDS_CARD = "data-words-card";
export const QUOTED_WORDS = "data-quoted-words";

function parsed(raw: string | undefined): unknown {
  try {
    return raw === undefined ? undefined : JSON.parse(unescapeHtml(raw));
  } catch {
    return undefined;
  }
}

/** The attribute on the override's state that names the card its words are from; empty where nothing says. */
export function wordsCardAttribute(card: QuotedWords["card"]): string {
  return card === undefined ? "" : `${WORDS_CARD}="${escapeHtml(JSON.stringify(card))}"`;
}

const quotedElement = (quoted: readonly QuotedWords[]): string =>
  `<template ${QUOTED_WORDS}="${escapeHtml(JSON.stringify(quoted))}"></template>`;

/**
 * The one empty element after a Live validation section that names the card
 * of each answer the section draws, once each, whichever template drew it. A
 * standing direction's answer is no card's, so it is left out, and a section
 * that draws no other has none.
 */
export function quotedWordsMark(quoted: readonly QuotedWords[]): string {
  const named = new Map(
    quoted
      .filter(({ card }) => card !== null)
      .map(({ words, card }) => [
        JSON.stringify([words, card]),
        { words, ...(card === undefined ? {} : { card }) },
      ]),
  );
  return named.size ? quotedElement([...named.values()]) : "";
}

const attributeOf = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** A saved sentence with the captain's words in its facts as `mark` gives them, or undefined when it holds none. */
function resaid(raw: string | undefined, mark: (words: string) => string) {
  const saved = sentenceSchema.safeParse(parsed(raw));
  if (!saved.success) return undefined;
  const words: string[] = [];
  const marked = saved.data.map((part) => {
    const kept = typeof part === "string" ? undefined : part.a?.words;
    if (typeof part === "string" || typeof kept !== "string") return part;
    words.push(kept);
    return { ...part, a: { ...part.a, words: mark(kept) } };
  });
  const [quoted] = words;
  if (quoted === undefined) return undefined;
  return {
    words: quoted,
    plain: sentenceEnglish(saved.data),
    marked,
    text: sentenceEnglish(marked),
  };
}

// The state's start tag, and the words it shows on rest right after it. A
// body an earlier version saved may spell its classes and attributes `fm`.
const STATE = /<span\b[^>]*\sdata-fact="override"[^>]*>/;
const REST = /<span\b[^>]*\sdata-rest="override"[^>]*>[^<]*<\/span>/;
const SAID = /\s(data-[a-z]+-said-(?:title|sentence))="([^"]*)"/;

/** An element's words on rest, as its attribute or its text, with their saved sentence beside them. */
function remarked(element: string, shown: string, mark: (words: string) => string): string {
  const raw = SAID.exec(element)?.[2];
  const plain = unescapeHtml(shown);
  const said = resaid(raw, mark);
  // Words that no longer read as their sentence, or that kept none, are marked whole.
  const text = said?.plain === plain ? said.text : mark(plain);
  const kept = said ? JSON.stringify(said.marked) : raw && mark(unescapeHtml(raw));
  return element
    .replace(SAID, (_, name) => ` ${name}="${escapeHtml(kept ?? "")}"`)
    .replace(/(\stitle="|^<span\b[^>]*data-rest="override"[^>]*>)[^"<]*/, (_, before) => {
      return `${before}${escapeHtml(text)}`;
    });
}

function withOverrideMarked(body: string, markOf: QuoteMark): string {
  const strip = splitSettleFacts(body);
  const state = strip && STATE.exec(strip.facts)?.[0];
  if (!strip || !state) return body;
  const shown = attributeOf(state, "title") ?? "";
  const card = parsed(attributeOf(state, WORDS_CARD)) as QuotedWords["card"];
  const words = resaid(SAID.exec(state)?.[2], (kept) => kept)?.words ?? unescapeHtml(shown);
  const mark = markOf({ words, card });
  if (!mark) return body;
  const facts = strip.facts
    .replace(STATE, () => remarked(state, shown, mark))
    .replace(REST, (rest) => remarked(rest, />([^<]*)</.exec(rest)?.[1] ?? "", mark));
  return strip.body.slice(0, strip.at) + facts + strip.body.slice(strip.at);
}

const ANSWERS = new RegExp(`<template ${QUOTED_WORDS}="([^"]*)"></template>`, "g");
/** An answer as the section words it (`validationConsentWords`): the app's words, then the label. */
const ANSWER = /^([^“]*“)([\s\S]+)(”)$/;
/** The same in a section saved before its answers named their cards, as the app's own template draws it. */
const OLDER_ANSWER = /Your (?:standing reply|yes on a card): “[\s\S]*?”(?=(?:&emsp;|\u2003))/g;

const answersIn = (raw: string | undefined): QuotedWords[] => {
  const saved = parsed(raw);
  return Array.isArray(saved) ? (saved as QuotedWords[]) : [];
};

function withAnswersMarked(body: string, markOf: QuoteMark): string {
  const named = [...body.matchAll(ANSWERS)].flatMap(([, raw]) => answersIn(raw));
  const quoted: readonly QuotedWords[] = named.length
    ? named
    : body.includes("data-live-validation")
      ? [...body.matchAll(OLDER_ANSWER)].map(([saved]) => ({ words: unescapeHtml(saved) }))
      : [];
  /** Each answer to mark, as it stands and as an agent reads it. */
  const marked = new Map<string, string>();
  for (const { words, card } of quoted) {
    const [, before, label, after] = ANSWER.exec(words) ?? [];
    const mark = label ? markOf({ words: label, card }) : undefined;
    if (label && mark) marked.set(words, `${before}${mark(label)}${after}`);
  }
  if (!marked.size) return body;
  // A section's template writes an apostrophe as an entity, a fact's attribute as it is.
  const forms = [...marked].flatMap(([words, read]) =>
    [escapeHtml, (text: string) => escapeHtml(text).replaceAll("'", "&#39;")].map(
      (written) => [written(words), written(read)] as const,
    ),
  );
  const readOf = new Map(forms);
  const either = [...readOf.keys()]
    .sort((a, b) => b.length - a.length)
    .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return body.replace(new RegExp([ANSWERS.source, ...either].join("|"), "g"), (found, raw) =>
    raw === undefined
      ? (readOf.get(found) ?? found)
      : quotedElement(
          answersIn(raw).map((answer) => ({
            ...answer,
            words: marked.get(answer.words) ?? answer.words,
          })),
        ),
  );
}

/**
 * A card's saved body with the words it quotes as the captain's as `markOf`
 * gives them, in every place the body keeps them: what a state shows on rest,
 * the sentence saved beside it, and an answer on its Live validation section.
 * Everything else stays to the character.
 */
export function withQuotesMarked(body: string, markOf: QuoteMark): string {
  return withOverrideMarked(withAnswersMarked(body, markOf), markOf);
}

/** The words a card's saved body quotes as the captain's, each with its card. */
export function quotesIn(body: string): QuotedWords[] {
  const quoted: QuotedWords[] = [];
  withQuotesMarked(body, (words) => {
    quoted.push(words);
    return undefined;
  });
  return quoted;
}
