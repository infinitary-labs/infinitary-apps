import { ElementType, parseDocument } from "htmlparser2";
import { type DomNode, ELEMENT_TYPES, NON_COPY } from "./cardHeadings";
import { BODY_PART_START, NOTE_KEY_MAX } from "./cardNotes";
import {
  CARD_MEDIA_HOST,
  CARD_PICTURE_HOST,
  parseCardMediaFileName,
  parseCardPictureFileName,
} from "./cardPictures";
import { hookAttributes } from "./codeNames";
import { APP_FRAME_SCHEME } from "./csp";

/** The elements a part is, by the plan's five words. */
const PART_TAGS = new Set([
  // paragraph
  "p",
  "pre",
  "blockquote",
  // list item
  "li",
  "dt",
  "dd",
  // table row
  "tr",
  // figure
  "figure",
  "img",
  "svg",
  "canvas",
  "picture",
  // question
  "fieldset",
  "label",
]);

/** A container a question is drawn as without a fieldset (the bridge reads these too). */
const QUESTION_ROLES = new Set(["group", "radiogroup"]);

/**
 * The host's own fragments: a settle card's (`SettleFacts.strip`,
 * `SettleFacts.followupNotice`), a plan card's Critique block (`planCritiqueDraw.ts`)
 * and a Review finding card's Advice block (`reviewAdviceDraw.ts`), with the Critique or Advice
 * line a kept card may still carry.
 */
const HOST_FRAGMENTS = [
  "data-facts",
  "data-followups",
  "data-inf-plan-critique",
  "data-inf-plan-critique-block",
  "data-inf-review-advice",
  "data-inf-review-advice-block",
];

/**
 * On the element a place's own question stands in (`src/core/orchestrator/placeQuestion.ts`). It is
 * one part whatever it says, and its key names only its ask: a note is kept with its part's key, and
 * the place's words are kept once, in the ask (docs/task-retention.md, "Words from outside").
 */
export const PLACE_QUESTION = "data-inf-place-question";

const PICTURE_PREFIX = `${APP_FRAME_SCHEME}://${CARD_PICTURE_HOST}/`;
const MEDIA_PREFIX = `${APP_FRAME_SCHEME}://${CARD_MEDIA_HOST}/`;

type Element = DomNode & { attribs?: Record<string, string>; startIndex?: number | null };

/** One part of a body: where its opening tag starts, and what it says. */
export type CardPart = { start: number; key: string };

function isPart(node: Element, name: string): boolean {
  if (PART_TAGS.has(name) || node.attribs?.[PLACE_QUESTION] !== undefined) return true;
  const role = node.attribs?.role?.trim().toLowerCase();
  return role !== undefined && QUESTION_ROLES.has(role);
}

function attributeValue(name: string, value: string): string {
  // A picture's copy is renamed on every call: the same picture, a new name.
  if (name === "src" && value.startsWith(PICTURE_PREFIX)) {
    if (parseCardPictureFileName(value.slice(PICTURE_PREFIX.length))) return "picture";
  }
  if (hookAttributes("demo").includes(name) && value.startsWith(MEDIA_PREFIX)) {
    if (parseCardMediaFileName(value.slice(MEDIA_PREFIX.length))) return "recording";
  }
  return value.replace(/\s+/g, " ").trim();
}

function serializedAttributes(node: Element, media?: ReadonlyMap<string, string>): string {
  const attribs = node.attribs;
  if (!attribs) return "";
  const entries = Object.entries(attribs);
  if (entries.length === 0) return "";
  return entries
    .map(
      ([key, value]) =>
        [key.toLowerCase(), media?.get(value) ?? attributeValue(key.toLowerCase(), value)] as const,
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}="${value}"`)
    .join(" ");
}

/** A part's markup, normalized: what two versions of it are compared by. */
function keyOf(node: Element, media?: ReadonlyMap<string, string>, includeScripts = false): string {
  if (node.type === ElementType.Text) return (node.data ?? "").replace(/\s+/g, " ").trim();
  if (!ELEMENT_TYPES.has(node.type)) return "";
  const name = node.name?.toLowerCase() ?? "";
  if (isHostFragment(node)) return "";
  if (!includeScripts && NON_COPY.has(name)) return "";
  const question = node.attribs?.[PLACE_QUESTION];
  if (question !== undefined) return `${PLACE_QUESTION}="${question}"`;
  const attributes = serializedAttributes(node, media);
  const keys = (node.children ?? [])
    .map((child) => keyOf(child as Element, media, includeScripts))
    .filter(Boolean);
  // A preview's part moves do not change its copy; inline text keeps its order.
  if (
    includeScripts &&
    !(node.children ?? []).some(
      (child) => child.type === ElementType.Text && ((child as Element).data ?? "").trim(),
    )
  )
    keys.sort();
  const inner = keys.join(" ");
  return `<${name}${attributes ? ` ${attributes}` : ""}>${inner}</${name}>`;
}

/** Same normalized key as `keyOf` with `includeScripts = false`, stopping once past `budget.remaining`. */
function keyOfBounded(
  node: Element,
  media: ReadonlyMap<string, string> | undefined,
  budget: { remaining: number },
): string | undefined {
  if (node.type === ElementType.Text) {
    const text = (node.data ?? "").replace(/\s+/g, " ").trim();
    budget.remaining -= text.length;
    return budget.remaining < 0 ? undefined : text;
  }
  if (!ELEMENT_TYPES.has(node.type)) return "";
  const name = node.name?.toLowerCase() ?? "";
  if (isHostFragment(node)) return "";
  if (NON_COPY.has(name)) return "";
  const question = node.attribs?.[PLACE_QUESTION];
  if (question !== undefined) {
    const out = `${PLACE_QUESTION}="${question}"`;
    budget.remaining -= out.length;
    return budget.remaining < 0 ? undefined : out;
  }
  const attributes = serializedAttributes(node, media);
  const open = `<${name}${attributes ? ` ${attributes}` : ""}>`;
  const close = `</${name}>`;
  budget.remaining -= open.length + close.length;
  if (budget.remaining < 0) return undefined;
  const keys: string[] = [];
  for (const child of (node.children ?? []) as Element[]) {
    const childKey = keyOfBounded(child, media, budget);
    if (childKey === undefined) return undefined;
    if (!childKey) continue;
    if (keys.length > 0) {
      budget.remaining -= 1;
      if (budget.remaining < 0) return undefined;
    }
    keys.push(childKey);
  }
  return `${open}${keys.join(" ")}${close}`;
}

const PARTS_CACHE_MAX = 32;
const MEDIA_VARIANTS_MAX = 4;

type CachedCardParts = {
  cardParts?: CardPart[];
  navParts?: NavigationPart[];
  blocks?: NavigationPart[];
  words?: string;
};

const partsCache = new Map<string, Map<string, CachedCardParts>>();

function mediaSignature(media?: ReadonlyMap<string, string>): string {
  if (!media || media.size === 0) return "";
  if (media.size === 1) {
    const first = media.entries().next().value;
    return first ? `${first[0]}\0${first[1]}` : "";
  }
  return [...media.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}\0${value}`)
    .join("\0");
}

function cachedEntry(body: string, media?: ReadonlyMap<string, string>): CachedCardParts {
  let byMedia = partsCache.get(body);
  if (byMedia) {
    partsCache.delete(body);
    partsCache.set(body, byMedia);
  } else {
    if (partsCache.size >= PARTS_CACHE_MAX) {
      const oldest = partsCache.keys().next().value;
      if (oldest !== undefined) partsCache.delete(oldest);
    }
    byMedia = new Map();
    partsCache.set(body, byMedia);
  }
  const sig = mediaSignature(media);
  let entry = byMedia.get(sig);
  if (!entry) {
    if (byMedia.size >= MEDIA_VARIANTS_MAX) {
      const oldest = byMedia.keys().next().value;
      if (oldest !== undefined) byMedia.delete(oldest);
    }
    entry = {};
    byMedia.set(sig, entry);
  }
  return entry;
}

export function cardParts(body: string, media?: ReadonlyMap<string, string>): CardPart[] {
  const entry = cachedEntry(body, media);
  if (!entry.cardParts) {
    const document = parseDocument(body, { decodeEntities: true, withStartIndices: true });
    const parts: CardPart[] = [];
    const walk = (nodes: Element[]): void => {
      for (const node of nodes) {
        if (!ELEMENT_TYPES.has(node.type)) continue;
        const name = node.name?.toLowerCase() ?? "";
        if (NON_COPY.has(name)) continue;
        if (isHostFragment(node)) continue;
        if (isPart(node, name) && typeof node.startIndex === "number") {
          parts.push({ start: node.startIndex, key: keyOf(node, media) });
          continue;
        }
        walk((node.children ?? []) as Element[]);
      }
    };
    walk(document.children as unknown as Element[]);
    entry.cardParts = parts;
  }
  return [...entry.cardParts];
}

/** Elements that sit in a line of words, so words in one belong to the block around it. */
const INLINE_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "font",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "time",
  "tt",
  "u",
  "var",
  "wbr",
]);

/** Fields a person picks or types in: their words are never a note's (`frameAnnotationScript.ts`). */
const FIELD_TAGS = new Set(["select", "textarea", "datalist"]);

/** Whether an element's own lines hold words, in it or in the inline elements of those lines. */
function holdsWords(node: Element): boolean {
  return ((node.children ?? []) as Element[]).some((child) => {
    if (child.type === ElementType.Text) return !!child.data?.trim();
    const name = child.name?.toLowerCase() ?? "";
    return INLINE_TAGS.has(name) && !isPart(child, name) && !isHostFragment(child)
      ? holdsWords(child)
      : false;
  });
}

function isHostFragment(node: Element): boolean {
  return HOST_FRAGMENTS.some((attribute) => node.attribs?.[attribute] !== undefined);
}

export type CardArea = { start: number; label: string; path: string; stableId?: string };
export type NavigationPart = CardPart & { heading: boolean; area?: CardArea };

/** The same normalized parts, extended with heading context for navigation alone. */
export function cardNavigationParts(
  body: string,
  media?: ReadonlyMap<string, string>,
): NavigationPart[] {
  const entry = cachedEntry(body, media);
  if (!entry.navParts) entry.navParts = readParts(body, media, { parts: true }).parts;
  return [...entry.navParts];
}

/**
 * The blocks outside every part that hold words of their own, such as a boxed row or a fold's title:
 * a note on selected words may sit in one, while Point at and revision navigation know only the parts.
 */
export function cardWordParts(body: string): NavigationPart[] {
  const entry = cachedEntry(body);
  if (!entry.blocks) entry.blocks = readParts(body, undefined, { blocks: true }).blocks;
  return [...entry.blocks];
}

/** Both navigation parts and word blocks from one parse, for `cardBodyMarkup` and `cardSize`. */
export function cardMarkupParts(body: string): {
  parts: NavigationPart[];
  blocks: NavigationPart[];
} {
  const entry = cachedEntry(body);
  if (!entry.navParts || !entry.blocks) {
    const read = readParts(body, undefined, {
      parts: !entry.navParts,
      blocks: !entry.blocks,
    });
    if (!entry.navParts) entry.navParts = read.parts;
    if (!entry.blocks) entry.blocks = read.blocks;
  }
  return { parts: [...entry.navParts], blocks: [...entry.blocks] };
}

/**
 * Every part a note may name: the parts, the blocks of words outside them, and last the body itself,
 * so words selected anywhere in a card have one (docs/card-threads.md, "Pointing at a card").
 */
export function cardNoteParts(body: string): NavigationPart[] {
  const entry = cachedEntry(body);
  if (!entry.navParts || !entry.blocks || entry.words === undefined) {
    const read = readParts(body, undefined, {
      parts: !entry.navParts,
      blocks: !entry.blocks,
      words: entry.words === undefined,
    });
    if (!entry.navParts) entry.navParts = read.parts;
    if (!entry.blocks) entry.blocks = read.blocks;
    if (entry.words === undefined) entry.words = read.words;
  }
  const key = `body:${entry.words.replace(/\s+/g, " ").trim()}`.slice(0, NOTE_KEY_MAX);
  return [...entry.navParts, ...entry.blocks, { start: BODY_PART_START, key, heading: false }];
}

type ReadPartsNeed = { parts?: boolean; blocks?: boolean; words?: boolean };

function readParts(
  body: string,
  media: ReadonlyMap<string, string> | undefined,
  need: ReadPartsNeed,
): { parts: NavigationPart[]; blocks: NavigationPart[]; words: string } {
  const wantParts = !!need.parts;
  const wantBlocks = !!need.blocks;
  const wantWords = !!need.words;
  const document = parseDocument(body, { decodeEntities: true, withStartIndices: true });
  const result: NavigationPart[] = [];
  const blocks: NavigationPart[] = [];
  const headings: Array<{ level: number; area: CardArea }> = [];
  const words = (node: Element): string =>
    node.type === ElementType.Text
      ? (node.data ?? "")
      : NON_COPY.has(node.name ?? "") ||
          isHostFragment(node) ||
          node.attribs?.[PLACE_QUESTION] !== undefined
        ? ""
        : (node.children ?? []).map((child) => words(child as Element)).join(" ");
  const walk = (nodes: Element[], ownerId?: string): void => {
    for (const node of nodes) {
      if (!ELEMENT_TYPES.has(node.type)) continue;
      const name = node.name?.toLowerCase() ?? "";
      if (NON_COPY.has(name) || isHostFragment(node)) continue;
      const start = node.startIndex;
      const level = /^h[1-6]$/.test(name) ? Number(name[1]) : 0;
      if (level && typeof start === "number") {
        const label = words(node).replace(/\s+/g, " ").trim();
        while (headings.length && headings[headings.length - 1]!.level >= level) headings.pop();
        const area: CardArea = {
          start,
          label,
          path: JSON.stringify([...headings.map((h) => h.area.label), label]),
          ...(node.attribs?.id || ownerId ? { stableId: node.attribs?.id || ownerId } : {}),
        };
        headings.push({ level, area });
        if (wantParts) result.push({ start, key: keyOf(node, media), heading: true, area });
      } else if (isPart(node, name) && typeof start === "number") {
        if (wantParts)
          result.push({
            start,
            key: keyOf(node, media),
            heading: false,
            ...(headings.at(-1) ? { area: headings.at(-1)!.area } : {}),
          });
      } else {
        if (
          wantBlocks &&
          typeof start === "number" &&
          !INLINE_TAGS.has(name) &&
          !FIELD_TAGS.has(name) &&
          holdsWords(node)
        ) {
          const key = keyOfBounded(node, media, { remaining: NOTE_KEY_MAX });
          if (key !== undefined)
            blocks.push({
              start,
              key,
              heading: false,
              ...(headings.at(-1) ? { area: headings.at(-1)!.area } : {}),
            });
        }
        walk((node.children ?? []) as Element[], node.attribs?.id || ownerId);
      }
    }
  };
  const top = document.children as unknown as Element[];
  if (wantParts || wantBlocks) walk(top);
  return { parts: result, blocks, words: wantWords ? top.map(words).join(" ") : "" };
}

/** Multiset matching is shared with the visual bars: moves are not changes. */
export function unmatchedParts<T extends CardPart>(
  before: readonly CardPart[],
  after: readonly T[],
): { added: T[]; removed: number } {
  const remaining = new Map<string, number>();
  for (const part of before) remaining.set(part.key, (remaining.get(part.key) ?? 0) + 1);
  const added: T[] = [];
  for (const part of after) {
    const left = remaining.get(part.key) ?? 0;
    if (left) remaining.set(part.key, left - 1);
    else added.push(part);
  }
  return { added, removed: [...remaining.values()].reduce((a, b) => a + b, 0) };
}

/** Preview changes can live outside ordinary parts, in their script or style. */
export function normalizedCardMarkup(body: string, media?: ReadonlyMap<string, string>): string {
  const document = parseDocument(body, { decodeEntities: true });
  return document.children
    .map((node) => keyOf(node as Element, media, true))
    .filter(Boolean)
    .sort()
    .join(" ");
}
