import { describe, expect, it } from "vitest";
import { DictatedDraft, type DraftTarget } from "./dictatedDraft";

// Outside issue #2389, "Show dictated text in the message box as I speak":
// a recording's words come in a piece at a time, and Escape takes them back
// out (docs/composer.md, "Voice"). The sentences are the two models' readings
// of a LibriVox clip.

/** A draft as a text field holds it, with the person typing in it. */
function field(text: string, caret = text.length) {
  const draft = { text, caret };
  const target: DraftTarget = {
    read: () => ({ ...draft }),
    write: (text, caret) => Object.assign(draft, { text, caret }),
    focus: () => {},
  };
  /** The person replaces `from` with `to`, and the caret goes after it. */
  const type = (from: string, to: string) => {
    const at = draft.text.indexOf(from);
    draft.text = draft.text.replace(from, to);
    draft.caret = at + to.length;
  };
  return { draft, target, type };
}

const FIRST = "Concord returned to its place";
const NEXT = "amidst the tents.";
const HEARD = "concord returned to its place amid the tents";
/** The same a moment earlier, in the middle of a word. */
const HALF_HEARD = "concord returned to its pla";

describe("dictated words in a draft", () => {
  it("go in at the caret, each piece after the one before it", () => {
    const { draft, target } = field("Read this:  Then stop.", 11);
    const dictated = new DictatedDraft(target);
    dictated.put(0, FIRST);
    // A click elsewhere in the draft leaves the recording's place where it was.
    draft.caret = 0;
    dictated.put(1, NEXT);
    expect(draft).toEqual({ text: `Read this: ${FIRST} ${NEXT} Then stop.`, caret: 0 });
  });

  it("go on where they stand while the person types around them", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.put(0, FIRST);
    type(`${FIRST} `, `${FIRST} And one more thing`);
    draft.text = `Note: ${draft.text}`;
    draft.caret += 6;
    dictated.put(1, NEXT);
    expect(draft).toEqual({
      text: `Note: ${FIRST} ${NEXT} And one more thing`,
      caret: `Note: ${FIRST} ${NEXT} And one more thing`.length,
    });
  });

  it("are the person's once edited, and later ones go in at the caret", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.put(0, FIRST);
    type("its place", "her tent");
    draft.caret = draft.text.length;
    dictated.put(1, NEXT);
    expect(draft.text).toBe(`Concord returned to her tent ${NEXT} `);
    dictated.takeBack();
    expect(draft.text).toBe("Concord returned to her tent ");
  });

  it("come out when the recording is abandoned, and the caret goes back", () => {
    const { draft, target } = field("Plan the release: then rest.", 17);
    const dictated = new DictatedDraft(target);
    dictated.put(0, FIRST);
    dictated.put(1, NEXT);
    dictated.takeBack();
    dictated.hear(1, HEARD);
    expect(draft).toEqual({ text: "Plan the release: then rest.", caret: 17 });
  });

  it("go on in another draft when theirs leaves the page, which keeps the ones it has", () => {
    const reply = field("Looks good.");
    const main = field("Fix the build.");
    const dictated = new DictatedDraft(reply.target);
    dictated.put(0, FIRST);
    dictated.move(reply.target, main.target);
    dictated.put(1, NEXT);
    expect(reply.draft.text).toBe(`Looks good. ${FIRST} `);
    expect(main.draft.text).toBe(`Fix the build. ${NEXT} `);
  });

  it("show as they are heard, and are corrected in place once the recording is over", () => {
    const { draft, target, type } = field("Read this:  Then stop.", 11);
    const dictated = new DictatedDraft(target);
    // A quiet piece before them brings no words.
    dictated.hear(1, HALF_HEARD);
    dictated.hear(1, HEARD);
    expect(draft.text).toBe(`Read this: ${HEARD} Then stop.`);
    dictated.close();
    // The person has already put a full stop after them.
    type(`${HEARD} Then`, `${HEARD}. Then`);
    dictated.put(1, `${FIRST} amidst the tents`);
    expect(draft.text).toBe(`Read this: ${FIRST} ${NEXT} Then stop.`);
  });

  it("stay as the person edited them, while the ones after go on and are corrected", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HALF_HEARD);
    type("returned", "went back");
    dictated.hear(0, HEARD);
    expect(draft.text).toBe("concord went back to its place amid the tents ");
    dictated.put(0, `${FIRST} ${NEXT}`);
    expect(draft.text).toBe(`concord went back to its place ${NEXT} `);
  });

  it("stay as edited in the word still being said, whatever Whisper makes of it", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HALF_HEARD);
    type("pla", "camp");
    dictated.hear(0, HEARD);
    expect(draft.text).toBe("concord returned to its camp amid the tents ");
    // Its words no longer line up with the live ones, so those stand.
    dictated.put(0, `Conquered, it returned to its place ${NEXT}`);
    expect(draft.text).toBe("concord returned to its camp amid the tents ");
  });

  it("stay as edited in a script that writes no spaces", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, "今日はいい天");
    type("今", "明");
    dictated.put(0, "今日はいい天気です。");
    expect(draft.text).toBe("明日はいい天気です。 ");
  });

  it("do not come back into a message that was sent or cleared", () => {
    const { draft, target } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    dictated.close();
    Object.assign(draft, { text: "", caret: 0 });
    dictated.put(0, FIRST);
    // Whisper can hear words in a piece the live model heard none in.
    dictated.put(1, NEXT);
    expect(draft.text).toBe("");
  });

  it("go on whole in the other draft when theirs leaves the page in the middle of a word", () => {
    const reply = field("Looks good.");
    const main = field("Fix the build.");
    const dictated = new DictatedDraft(reply.target);
    dictated.hear(0, HALF_HEARD);
    dictated.move(reply.target, main.target);
    dictated.hear(0, HEARD);
    dictated.put(0, `${FIRST} ${NEXT}`);
    expect(reply.draft.text).toBe(`Looks good. ${HALF_HEARD} `);
    expect(main.draft.text).toBe(`Fix the build. place ${NEXT} `);
  });
});

// Formal verification, bounded check. The rule, from #2389's words that
// show as they are said and are corrected in place: whatever order live words and
// Whisper's come in, and whatever the person types beside them meanwhile, the
// draft ends as what they typed with Whisper's words in spoken order in one
// place. Live words of all pieces come in spoken order, and so do Whisper's;
// every way the two and three keystrokes can fall between each other runs,
// for up to 3 pieces.
describe("the order live and corrected words come in", () => {
  type Step = (dictated: DictatedDraft, typing: ReturnType<typeof field>) => void;

  /** Every way to deal the steps of each lane into one line, each lane in its own order. */
  function* deals(lanes: Step[][]): Generator<Step[]> {
    if (lanes.every((lane) => lane.length === 0)) yield [];
    for (const [index, lane] of lanes.entries()) {
      const [next, ...later] = lane;
      if (!next) continue;
      for (const rest of deals(lanes.with(index, later))) yield [next, ...rest];
    }
  }

  it("ends with Whisper's words in spoken order and every key the person typed", () => {
    const typing: Step[] = ["x", "y", "z"].map((key, index) => (_, { draft }) => {
      // Before the words, after them, and before them again.
      const at = index % 2 === 0 ? 0 : draft.text.length;
      draft.text = draft.text.slice(0, at) + key + draft.text.slice(at);
      if (draft.caret >= at) draft.caret++;
    });
    let orders = 0;
    for (const pieces of [1, 2, 3]) {
      const spoken = Array.from({ length: pieces }, (_, piece) => piece);
      const live = spoken.flatMap((piece): Step[] => [
        (dictated) => dictated.hear(piece, `heard${piece}`),
        (dictated) => dictated.hear(piece, `heard${piece} more`),
      ]);
      const read = spoken.map(
        (piece): Step =>
          (dictated) =>
            dictated.put(piece, `Read${piece}.`),
      );
      for (const steps of deals([live, read, typing])) {
        const typed = field("|", 1);
        const dictated = new DictatedDraft(typed.target);
        for (const step of steps) step(dictated, typed);
        orders++;
        const { text } = typed.draft;
        const words = spoken.map((piece) => `Read${piece}.`).join(" ");
        const around = text.replace(words, "");
        if (!text.includes(words) || around.replaceAll(" ", "").length !== 4)
          throw new Error(`"${text}" after ${steps.length} steps, order ${orders}`);
      }
    }
    // 6!/(2!1!3!) + 9!/(4!2!3!) + 12!/(6!3!3!)
    expect(orders).toBe(60 + 1_260 + 18_480);
  });
});
