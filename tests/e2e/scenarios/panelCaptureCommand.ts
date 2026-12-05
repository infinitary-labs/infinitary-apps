import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

export const PANEL_CAPTURE_COMMAND_ASK = "inspect the panel on its rail";

export const panelCaptureCommand: Scenario = () => (request) => {
  if (
    request.isFirstmate &&
    request.wantsStream &&
    !request.hasToolResults &&
    request.latestUserTail.includes(PANEL_CAPTURE_COMMAND_ASK)
  ) {
    return {
      calls: [
        {
          name: "spawn_crewmate",
          args: {
            title: "Inspect the panel",
            goal: PANEL_CAPTURE_COMMAND_ASK,
            user_words: PANEL_CAPTURE_COMMAND_ASK,
            personal_ui: true,
          },
        },
      ],
    };
  }
  if (
    !request.isFirstmate &&
    request.wantsStream &&
    request.body.includes(PANEL_CAPTURE_COMMAND_ASK)
  ) {
    if (!calledTool(request.body, "place_panel"))
      return { calls: [{ name: "place_panel", args: { id: "shaky" } }] };
    if (!calledTool(request.body, "capture_panel"))
      return { calls: [{ name: "capture_panel", args: { id: "shaky" } }] };
    if (!calledTool(request.body, "report"))
      return { calls: [{ name: "report", args: { text: "Inspected the panel." } }] };
    return { text: "done" };
  }
  return undefined;
};
