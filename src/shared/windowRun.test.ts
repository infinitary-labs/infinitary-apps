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

  // Commands that change saved or running state or write a file, with no confirm after them.
  const changing = [
    "updates.now",
    "updates.later",
    "automation.pause-all",
    "browser.control",
    "viewer.save-picture",
    "message.take-back",
  ];

  it("refuses the commands whose catalog risk is close or edit and the six that change state, and runs the rest", () => {
    for (const id of searched) {
      const risk = KEYBOARD_COMMANDS[id].risk;
      const refusal = windowRunRefusal(id);
      if (risk === "close" || risk === "edit" || changing.includes(id))
        expect(refusal, id).not.toBeNull();
      else expect(refusal, id).toBeNull();
    }
  });

  it("refuses Update now, which installs and restarts with no wait for running work", () => {
    expect(windowRunRefusal("updates.now")).toContain("restarts the app");
  });

  it("refuses Pause all automations, which pauses and saves every automation", () => {
    expect(windowRunRefusal("automation.pause-all")).toContain("pauses and saves every automation");
  });

  it("refuses Take or return browser control, which hands the task's browser to or from the person", () => {
    expect(windowRunRefusal("browser.control")).toContain("control of the task's browser");
  });

  it("refuses Save the picture, which writes the open picture to a file", () => {
    expect(windowRunRefusal("viewer.save-picture")).toContain("writes the open picture");
  });

  it("refuses Revert your last message in words of its own, not the ones that point to card act", () => {
    const refusal = windowRunRefusal("message.take-back");
    expect(refusal).toContain("takes back the last message you sent");
    expect(refusal).not.toContain("card act");
  });

  it("refuses Update later, which saves that the update waits", () => {
    expect(windowRunRefusal("updates.later")).toContain("saves that the update waits");
  });

  it("names a card's buttons as closes that card act presses, never a run", () => {
    for (const id of ["cards.choice-1", "cards.choice-4", "cards.done", "cards.decline"])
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
