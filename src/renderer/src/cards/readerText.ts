/**
 * What the card reader speaks, as offsets into the words Find in this card
 * reads (docs/read-aloud.md): the pure part, which needs no page.
 */

export type ReadSpan = { start: number; end: number };

/** The mark between two blocks of words (cardFind.ts, BETWEEN_BLOCKS): a sentence never runs across it. */
const BETWEEN_BLOCKS = "\u0000";

/** A segment with no letter or number, such as a lone dash or a bullet, is nothing to say. */
const SPEAKABLE = /[\p{L}\p{N}]/u;

/**
 * The sentences of one run of a card's words, in reading order. Each block is
 * split by the platform's own rules for the language, so an abbreviation or a
 * decimal point does not end one; each sentence's span leaves out the space
 * around it.
 */
export function sentencesOf(text: string, language: string): ReadSpan[] {
  const segmenter = new Intl.Segmenter(language, { granularity: "sentence" });
  const found: ReadSpan[] = [];
  let blockStart = 0;
  for (const block of text.split(BETWEEN_BLOCKS)) {
    for (const part of segmenter.segment(block)) {
      const lead = part.segment.length - part.segment.trimStart().length;
      const words = part.segment.trim();
      if (!SPEAKABLE.test(words)) continue;
      const start = blockStart + part.index + lead;
      found.push({ start, end: start + words.length });
    }
    blockStart += block.length + BETWEEN_BLOCKS.length;
  }
  return found;
}

/** The word at `at`, as offsets into `text`, or the next one after it when `at` is between words. */
export function wordAt(text: string, at: number, language: string): ReadSpan | null {
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  for (const part of segmenter.segment(text)) {
    const end = part.index + part.segment.length;
    if (part.isWordLike && end > at) return { start: part.index, end };
  }
  return null;
}
