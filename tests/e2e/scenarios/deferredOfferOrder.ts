import type { Scenario } from "../mockProvider";
import { indexTaskId, sinceLastUser } from "../providerRequest";
import { mockStory } from "./changeStory";
import {
  DESTINATION_STORY_MARKER,
  DESTINATION_STORY_TITLE,
  destinationStory,
} from "./destinationStory";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

export const ADVANCE_OFFER = "Prepare the next meter revision.";

// The provider holds calls at the two author boundaries; only the test can release them.
export const deferredOfferOrder: Scenario = () => {
  const initial = destinationStory(false)();
  return (request) => {
    if (!request.wantsStream || !request.body.includes(ADVANCE_OFFER)) return initial(request);
    if (request.isFirstmate) {
      const { results } = sinceLastUser(request.body);
      if (results.length) return { text: "The meter author has the update." };
      const task = indexTaskId(request.body, `meterlab ${DESTINATION_STORY_MARKER}`);
      if (!task) return { text: "The meter task is not available." };
      return {
        calls: [{ name: "steer_crewmate", args: { task_id: task, message: ADVANCE_OFFER } }],
      };
    }
    const { results, pending } = mergeShellTurn(request.body, ADVANCE_OFFER);
    if (pending) return { text: "" };
    if (!results.length) return { calls: [{ name: "check_change", args: {} }] };
    if (results.length === 1)
      return { calls: [mergeShellCall(request.body, "git rev-parse main HEAD")] };
    const reading = results.find((result) => /[0-9a-f]{40}\n[0-9a-f]{40}/.test(result));
    if (!reading) return { text: "Waiting for the committed revision." };
    if (results.length === 2)
      return {
        threadHeld: [
          {
            name: "show_merge_card",
            args: {
              id: "merge-meter",
              story: mockStory(DESTINATION_STORY_TITLE, reading),
              since_seen: "The dial is included.",
            },
          },
        ],
      };
    if (results.length === 3) return { threadHeld: [{ name: "check_change", args: {} }] };
    if (results.length === 4)
      return {
        threadHeld: [
          { name: "report", args: { text: "The dial revision is ready for its release." } },
        ],
      };
    return { text: "The revision is recorded." };
  };
};
