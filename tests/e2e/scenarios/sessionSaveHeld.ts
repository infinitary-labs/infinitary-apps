import { MOCK_FM_NOD_TEXT, type Scenario } from "../mockProvider";

/** In a message whose turn the journey holds before the first mate's answer (`releaseThreadAnswer`). */
export const HELD_SAVE_ASK = "how are the session audits going?";

/**
 * A first mate that looks at the crew once the journey lets it, then says it
 * is done: the journey puts the session file back in its place while the
 * model still has the turn and nothing else is saved.
 */
export const sessionSaveHeld: Scenario = () => {
  let looked = false;
  return ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream) return undefined;
    if (hasToolResults && looked) {
      looked = false;
      return { text: MOCK_FM_NOD_TEXT };
    }
    if (hasToolResults || !latestUserTail.includes(HELD_SAVE_ASK)) return undefined;
    looked = true;
    return { threadHeld: [{ name: "crew_status", args: {} }] };
  };
};
