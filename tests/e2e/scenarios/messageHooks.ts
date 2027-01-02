import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * Pi crewmates under the person's message hooks (docs/hooks.md, "At a
 * message"). The steered crewmate notes progress on its brief and that step
 * is held until the journey lets it go, so the first mate's steer lands in
 * its running turn; it reports once it reads the steer.
 */

/** The steered crewmate's task title, in its brief. */
export const STEERED_MARKER = "chart the harbour soundings behind message hooks";
/** The first mate's steer into that crewmate's running turn. */
export const STEER_WORDS = "sound the north channel as well";
/** The progress note the steered crewmate's held step makes. */
export const HELD_PROGRESS = "The south channel is sounded.";
/** The steered crewmate's report once it read the steer. */
export const STEERED_REPORT = "Both channels are sounded: four fathoms at the bar.";

const report = (text: string): { calls: ScriptedCall[] } => ({
  calls: [{ name: "report", args: { text } }],
});

export function messageHooks(): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream) return undefined;
      if (!body.includes(STEERED_MARKER)) return undefined;
      const { user, results } = sinceLastUser(body);
      if (user.includes(STEER_WORDS))
        return results.length === 0 ? report(STEERED_REPORT) : { text: "" };
      if (!user.includes(STEERED_MARKER) || results.length > 0) return { text: "" };
      return { threadHeld: [{ name: "note_progress", args: { text: HELD_PROGRESS } }] };
    };
}
