import { describe, expect, it, vi } from "vitest";
import { type RightClickFacts, windowMenuRows } from "./browserMenu";

vi.mock("electron", () => ({ BrowserWindow: {}, clipboard: {}, Menu: {} }));

/**
 * Intent: INF-7969's approved plan, part pointer-copy: the window's right-click menu offers Copy
 * over selected words, Cut, Copy, Paste and Select all in a text field as its edit flags allow,
 * and no menu over nothing selected. Each reading is Electron's own `context-menu` facts, read in
 * the app's window from a right click on that place.
 */
describe("the window's right-click menu", () => {
  it("offers Copy alone over words selected in a card", () => {
    const words: RightClickFacts = {
      selectionText: "The Windows installer step stopped after the signing tool answered",
      isEditable: false,
      linkURL: "",
      editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: true },
    };
    expect(windowMenuRows(words)).toEqual([{ pick: "copy", enabled: true }]);
  });

  it("offers no menu over a card with nothing selected", () => {
    const nothing: RightClickFacts = {
      selectionText: "",
      isEditable: false,
      linkURL: "",
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
    };
    expect(windowMenuRows(nothing)).toEqual([]);
  });

  it("offers a text field's four edits, greying out what its flags refuse", () => {
    const field: RightClickFacts = {
      selectionText: "",
      isEditable: true,
      linkURL: "",
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
    };
    expect(windowMenuRows(field)).toEqual([
      { pick: "cut", enabled: false },
      { pick: "copy", enabled: false },
      { pick: "paste", enabled: false },
      "separator",
      { pick: "select-all", enabled: true },
    ]);
  });

  /**
   * Intent: issue #3735, a link in a card offers Copy address. A link into the card's own page
   * reads about:srcdoc, an address nothing outside the card can open.
   */
  it("offers Copy address over a link that leads outside the card", () => {
    const link = (linkURL: string): RightClickFacts => ({
      selectionText: "",
      isEditable: false,
      linkURL,
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
    });
    expect(windowMenuRows(link("https://github.com/infinitary-labs/infinitary-apps"))).toEqual([
      { pick: "copy-address", enabled: true },
    ]);
    expect(windowMenuRows(link("about:srcdoc#checked-facts"))).toEqual([]);
  });
});
