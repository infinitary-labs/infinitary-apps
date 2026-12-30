import { describe, expect, it } from "vitest";
import { DictatedDraft, type DraftTarget } from "./dictatedDraft";

// Outside issue #2389, "Show dictated text in the message box as I speak":
// a recording's words come in a piece at a time, and Escape takes them back
// out (docs/composer.md, "Voice"). The sentences are Whisper's readings of a
// LibriVox clip.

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
});
