import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { indexTaskId, providerMessages, sinceLastUser } from "../providerRequest";
import { mockStory } from "./changeStory";
import {
  DESTINATION_STORY_MARKER,
  DESTINATION_STORY_TITLE,
  destinationStory,
} from "./destinationStory";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

export const ADVANCE_OFFER = "Prepare the next meter revision.";
export const PUBLISH_LATEST = "Publish the latest meter revision.";

// The provider holds calls at the two author boundaries; only the test can release them.
export const deferredOfferOrder: Scenario = () => {
  const initial = destinationStory(false)();
  let latestStep = 0;
  return (request) => {
    if (
      !request.wantsStream ||
      (!request.body.includes(ADVANCE_OFFER) && !request.body.includes(PUBLISH_LATEST))
    )
      return initial(request);
    if (request.isFirstmate) {
      const { user, results } = sinceLastUser(request.body);
      if (!user.includes(ADVANCE_OFFER) && !user.includes(PUBLISH_LATEST)) return initial(request);
      if (results.length) return { text: "The meter author has the update." };
      const task = indexTaskId(request.body, `meterlab ${DESTINATION_STORY_MARKER}`);
      if (!task) return { text: "The meter task is not available." };
      return {
        calls: [
          {
            name: "steer_crewmate",
            args: {
              task_id: task,
              message: user.includes(PUBLISH_LATEST) ? PUBLISH_LATEST : ADVANCE_OFFER,
            },
          },
        ],
      };
    }
    if (request.body.includes(PUBLISH_LATEST)) {
      const { readings, pending } = browserShellMessages(providerMessages(request.body));
      if (pending) return { text: "" };
      if (latestStep === 0) {
        latestStep = 1;
        return { calls: [mergeShellCall(request.body, "git rev-parse main HEAD")] };
      }
      if (latestStep === 1) {
        const reading = readings
          .map((message) => message.text)
          .findLast((text) => /[0-9a-f]{40}\n[0-9a-f]{40}/.test(text));
        if (!reading) return { text: "Waiting for the latest commit." };
        latestStep = 2;
        return {
          calls: [
            {
              name: "show_merge_card",
              args: {
                id: "merge-meter",
                story: mockStory(DESTINATION_STORY_TITLE, reading),
                since_seen: "The gauge is included.",
              },
            },
          ],
        };
      }
      if (latestStep === 2) {
        latestStep = 3;
        return { calls: [{ name: "report", args: { text: "The latest revision is ready." } }] };
      }
      return { text: "The latest revision is recorded." };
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
