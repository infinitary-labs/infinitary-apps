import { straightMarks } from "@shared/straightMarks";
import { evenSpacing } from "../knowledge/access";

const WORD = /[\p{L}\p{N}\p{M}]/u;
/** An apostrophe inside a word: "can" is no quote of "can't". */
const APOSTROPHE = /['\u2019]/;
/** Scripts written without spaces between words, where a neighboring letter says nothing. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** A lone mark, such as the question mark of a question, quotes nothing. */
const SAYS_SOMETHING = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;

const spacedLetter = (char: string | undefined): boolean =>
  char !== undefined && WORD.test(char) && !UNSPACED.test(char);

/** Whether a cut between the end of `before` and the start of `after` falls inside a word. */
function cutsWord(before: string, after: string): boolean {
  const left = [...before.slice(-4)];
  const right = [...after.slice(0, 4)];
  if (APOSTROPHE.test(left.at(-1) ?? "")) left.pop();
  else if (APOSTROPHE.test(right[0] ?? "")) right.shift();
  return spacedLetter(left.at(-1)) && spacedLetter(right[0]);
}

/**
 * The words of `said`, one message or reply, that `quote` copies, as the
 * captain wrote them, or undefined where it holds none: the same characters
 * in the same order, whole words, with spacing and line breaks evened out,
 * curly marks read as straight ones and nothing else read
 * (docs/delivery-rigor.md, "The holds").
 */
export function quoted(said: string, quote: string): string | undefined {
  const words = straightMarks(evenSpacing(quote));
  const written = evenSpacing(said);
  const source = straightMarks(written);
  if (!SAYS_SOMETHING.test(words)) return undefined;
  for (let at = source.indexOf(words); at !== -1; at = source.indexOf(words, at + 1))
    if (!cutsWord(source.slice(0, at), words) && !cutsWord(words, source.slice(at + words.length)))
      return written.slice(at, at + words.length);
  return undefined;
}
