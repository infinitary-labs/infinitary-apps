import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { toolCallCount } from "../providerRequest";

export const READ_PROMPT_MARKER = "write two cards to read";

export const READ_FIRST = {
  title: "The first card to read",
  sentences: ["Every feature works from the keyboard.", "A new command joins the catalog."],
};

export const READ_SECOND = {
  title: "The second card to read",
  sentences: ["The reading carries on here."],
};

const note = (card: { title: string; sentences: string[] }): ScriptedCall => ({
  name: "emit_card",
  args: { title: card.title, body: `<p>${card.sentences.join(" ")}</p>` },
});

/** A crewmate that puts up two short cards, one after the other. */
export const readAloudCards: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail }) => {
    if (isFirstmate || !wantsStream || !latestUserTail.includes(READ_PROMPT_MARKER)) return;
    const emits = toolCallCount(latestUserTail, "emit_card");
    if (emits === 0) return { calls: [note(READ_FIRST)] };
    if (emits === 1) return { calls: [note(READ_SECOND)] };
    return undefined;
  };
