import { describe, expect, it } from "vitest";
import { DictatedDraft, type DraftTarget } from "./dictatedDraft";

// Outside issue #2389, "Show dictated text in the message box as I speak":
// words show as they are heard and Whisper corrects them where they stand
// (docs/composer.md, "Voice"). The sentences and what the live model made of
// them are readings of a LibriVox clip.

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

const HEARD = "concord returned to its place amid the tents";
const READ = "Concord returned to its place amidst the tents.";

describe("dictated words in a draft", () => {
  it("grow at the caret as they are heard, and Whisper's take their place", () => {
    const { draft, target } = field("Read this:  Then stop.", 11);
    const dictated = new DictatedDraft(target);
    dictated.hear(0, "concord returned");
    dictated.hear(0, HEARD);
    expect(draft.text).toBe(`Read this: ${HEARD} Then stop.`);
    dictated.put(0, READ);
    expect(draft).toEqual({
      text: `Read this: ${READ} Then stop.`,
      caret: `Read this: ${READ}`.length,
    });
  });

  it("are corrected after the release while the person types on around them", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    dictated.close();
    type(`${HEARD} `, `${HEARD} And one more thing`);
    draft.text = `Note: ${draft.text}`;
    draft.caret += 6;
    dictated.put(0, READ);
    expect(draft).toEqual({
      text: `Note: ${READ} And one more thing`,
      caret: `Note: ${READ} And one more thing`.length,
    });
  });

  it("are corrected when the person has already put a full stop after them", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    dictated.close();
    // Backspace over the space the words brought, then the stop.
    type(`${HEARD} `, `${HEARD}. Next`);
    dictated.put(0, "Concord returned to its place amidst the tents");
    expect(draft.text).toBe("Concord returned to its place amidst the tents. Next");
  });

  it("stay as the person edited them, whatever Whisper makes of them later", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    type("amid the tents", "among the tents");
    dictated.close();
    dictated.put(0, READ);
    expect(draft.text).toBe("concord returned to its place among the tents ");
  });

  it("stay as the person edited them while the recording goes on, and new words go in at the caret", () => {
    const { draft, target, type } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    type("amid the tents", "among the tents");
    draft.caret = draft.text.length;
    dictated.put(0, READ);
    expect(draft.text).toBe("concord returned to its place among the tents ");
    dictated.hear(1, "then the tents were struck");
    expect(draft.text).toBe(
      "concord returned to its place among the tents then the tents were struck ",
    );
  });

  it("do not come back into a message that was sent or cleared", () => {
    const { draft, target } = field("");
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    dictated.close();
    Object.assign(draft, { text: "", caret: 0 });
    dictated.put(0, READ);
    // Whisper can hear words in a piece the live model heard none in.
    dictated.put(1, "Then the tents were struck.");
    expect(draft.text).toBe("");
  });

  it("come out when the recording is abandoned, and nothing late goes in", () => {
    const { draft, target } = field("Plan the release: then rest.", 17);
    const dictated = new DictatedDraft(target);
    dictated.hear(0, HEARD);
    dictated.takeBack();
    dictated.put(0, READ);
    expect(draft).toEqual({ text: "Plan the release: then rest.", caret: 17 });
  });

  it("start after a piece with no words in it, such as a quiet moment before talking", () => {
    const { draft, target } = field("Read this:");
    const dictated = new DictatedDraft(target);
    dictated.hear(1, HEARD);
    expect(draft.text).toBe(`Read this: ${HEARD} `);
    dictated.takeBack();
    expect(draft.text).toBe("Read this:");
  });

  it("go on in another draft when theirs leaves the page, which keeps the ones it has", () => {
    const reply = field("Looks good.");
    // The main message opens with the same words, which are its own.
    const main = field("Concord: concord returned. ");
    const dictated = new DictatedDraft(reply.target);
    dictated.hear(0, "concord returned");
    dictated.move(reply.target, main.target);
    dictated.hear(0, HEARD);
    expect(reply.draft.text).toBe("Looks good. concord returned ");
    expect(main.draft.text).toBe("Concord: concord returned. to its place amid the tents ");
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
