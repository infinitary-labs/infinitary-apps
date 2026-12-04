import { describe, expect, it } from "vitest";
import { COMMAND_IDS, KEYBOARD_COMMANDS, type PanelCommand, panelCommandId } from "./keyboard";
import { windowRunRefusal } from "./windowRun";

/**
 * `infinitary-axi window run` takes the commands that navigate or show and
 * refuses the ones that close a card or edit what a person types, as the
 * approved plan for moving the window by voice states.
 */
describe("which window commands run from outside the window", () => {
  const searched = COMMAND_IDS.filter(
    (id) => KEYBOARD_COMMANDS[id].scope === "window" && id !== "commands.search",
  );

  it("refuses exactly the commands whose catalog risk is close or edit, and runs the rest", () => {
    for (const id of searched) {
      const risk = KEYBOARD_COMMANDS[id].risk;
      const refusal = windowRunRefusal(id);
      if (risk === "close" || risk === "edit") expect(refusal, id).not.toBeNull();
      else expect(refusal, id).toBeNull();
    }
  });

  it("names a card's buttons as closes that card act presses, never a run", () => {
    for (const id of ["cards.choice-1", "cards.choice-4"])
      expect(windowRunRefusal(id)).toContain("card act");
  });

  it("refuses a name that is no window command, command search itself and a message field's key", () => {
    expect(windowRunRefusal("nothing.here")).toContain("not a window command");
    expect(windowRunRefusal("commands.search")).toContain("not a window command");
    const fieldOnly = COMMAND_IDS.find((id) => KEYBOARD_COMMANDS[id].scope !== "window");
    if (fieldOnly) expect(windowRunRefusal(fieldOnly)).toContain("not a window command");
  });

  it("lets a panel's command through unseen, and judges it once the window names its panels", () => {
    const id = panelCommandId("tasks", "next");
    const panel: PanelCommand = { id, label: "Next task", panel: "Tasks", keys: [] };
    expect(windowRunRefusal(id)).toBeNull();
    expect(windowRunRefusal(id, [panel])).toBeNull();
    expect(windowRunRefusal(id, [])).toContain("not a window command");
  });
});
