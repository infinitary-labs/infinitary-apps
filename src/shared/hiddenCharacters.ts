/**
 * Characters a person cannot see in code they are deciding on: ones that
 * reorder the words around them, draw nothing, or end a line where none is
 * shown. A change's lines show each as a mark naming it, so code never reads
 * in another order than it runs (docs/card-authoring.md, "Reading a change's
 * lines").
 */
const HIDDEN =
  /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u2800\ufff9-\ufffb]/gu;

/** A picture character, with the joiners and styles that only make one picture of several. */
const EMOJI =
  /\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?(?:\u200d\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)*/gu;

const mark = (character: string): string =>
  `\u27e8U+${(character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}\u27e9`;

const marked = (text: string): string =>
  text.replace(HIDDEN, (character) => (character === "\t" ? character : mark(character)));

/** `text` with every hidden character as a mark such as ⟨U+202E⟩; a tab and a whole emoji stay. */
export function markHidden(text: string): string {
  let out = "";
  let from = 0;
  for (const emoji of text.matchAll(EMOJI)) {
    out += marked(text.slice(from, emoji.index)) + emoji[0];
    from = emoji.index + emoji[0].length;
  }
  return out + marked(text.slice(from));
}
