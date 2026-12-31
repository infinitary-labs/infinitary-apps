import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages, toolCallCount } from "../providerRequest";
import { mockStory } from "./changeStory";

/**
 * Issue 2666: a crewmate commits and pushes in a project set to Leave merges
 * to me, then asks show_merge_card for its card. The app shows the finished
 * change as a ready note with no actions, and the scripted crewmate reports.
 */
export const LEAVE_MERGES_CHANGE_MARKER = "leave the meter fix for review";
export const LEAVE_MERGES_CHANGE_TITLE = "fix: the meter reads on time";

export const leaveMergesChange: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(LEAVE_MERGES_CHANGE_MARKER)) return undefined;
    const messages = providerMessages(body);
    if (calledTool(body, "report")) return { text: "Waiting for the recorded work." };
    if (!calledTool(body, "bash"))
      return {
        calls: [
          {
            name: "bash",
            args: {
              background: true,
              command: `printf 'reads on time\\n' > meter.txt && git add meter.txt && git commit -m '${LEAVE_MERGES_CHANGE_TITLE}' && git push origin HEAD && git rev-parse main HEAD`,
            },
          },
        ],
      };
    const reading = messages
      .map((message) => message.text)
      .find((text) => /[0-9a-f]{40}\n[0-9a-f]{40}/.test(text));
    if (!reading) return { text: "Waiting for the committed change." };
    if (/Showed the finished change as a note with no actions from story revision \d/.test(body))
      return { calls: [{ name: "report", args: { text: "The meter fix is ready for review." } }] };
    const shows = toolCallCount(body, "show_merge_card");
    if (shows === 0)
      return {
        calls: [
          {
            name: "show_merge_card",
            args: { id: "ready-meter", story: mockStory(LEAVE_MERGES_CHANGE_TITLE, reading) },
          },
        ],
      };
    if (shows >= 3) return { text: "The ready note is still missing a step." };
    const again: ScriptedCall[] = [
      { name: "check_change", args: {} },
      { name: "show_merge_card", args: { id: "ready-meter" } },
    ];
    return { calls: again };
  };
