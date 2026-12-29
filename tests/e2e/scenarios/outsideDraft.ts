import type { Scenario } from "../mockProvider";
import { type ChatRequest, calledTool, messageText, toolResults } from "../providerRequest";

export const OUTSIDE_DRAFT_PROMPT_MARKER = "open the meter fix as a draft with the host's own tool";
export const OUTSIDE_DRAFT_CARD_TITLE = "The meter fix is ready as a draft";

/**
 * A crewmate that pushes its branch, opens a draft there with the host's own command line, which
 * `openDraft` stands in for, and shows a merge card with no saved story.
 */
export function outsideDraft(openDraft: () => void): Scenario {
  return () => {
    let opened = false;
    return ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream || !body.includes(OUTSIDE_DRAFT_PROMPT_MARKER))
        return undefined;
      const messages = (JSON.parse(body) as ChatRequest).messages ?? [];
      const results = messages.flatMap(toolResults);
      const pushed = [...results, ...messages.map((message) => messageText(message.content))].some(
        (reading) => /pushed-at [0-9a-f]{40}/.test(reading),
      );
      if (!calledTool(body, "bash"))
        return {
          calls: [
            {
              name: "bash",
              args: {
                background: true,
                command:
                  'git commit --allow-empty -m "fix: the meter reads on time" && git push origin HEAD && echo "pushed-at $(git rev-parse HEAD)"',
              },
            },
          ],
        };
      if (!pushed) return { text: "Waiting for the push." };
      if (calledTool(body, "emit_card")) return { text: "done" };
      if (!opened) {
        openDraft();
        opened = true;
      }
      if (!results.some((result) => result.includes("facts: ")))
        return { calls: [{ name: "check_change", args: {} }] };
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              id: "merge-meter-fix",
              title: OUTSIDE_DRAFT_CARD_TITLE,
              body: "<h3>Why</h3><p>The meter read late.</p><h3>What changed</h3><p>It reads on time.</p><h3>Before</h3><p>Late.</p><h3>After</h3><p>On time.</p>",
              actions: [
                {
                  id: "merge",
                  label: "Merge the pull request",
                  default: true,
                  effect: { kind: "merge", after: "close" },
                },
              ],
            },
          },
          { name: "report", args: { text: "The meter fix is a draft and its checks passed." } },
        ],
      };
    };
  };
}
