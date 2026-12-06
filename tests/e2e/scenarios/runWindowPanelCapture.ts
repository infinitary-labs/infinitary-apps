import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

/**
 * Scripted first-mate and crewmate turns for split-process `capture_panel`
 * verification in `tests/e2e/run-window.spec.ts` (docs/run.md, "Panels"):
 * builds and places a disposable panel, captures it docked across the local
 * door in both themes, then captures again while Settings hides the rails
 * and once more after the desktop window closes.
 */
export const SPLIT_PANEL_ID = "split-clock";
export const SPLIT_PANEL_TITLE = "Split clock";
export const SPLIT_PANEL_TEXT = "Split clock live";

export const SPLIT_PANEL_BUILD_MARKER = "split-capture-build:";
export const SPLIT_PANEL_SETTINGS_MARKER = "split-capture-settings:";
export const SPLIT_PANEL_DRAWN_MARKER = "split-capture-drawn:";
export const SPLIT_PANEL_CLOSED_MARKER = "split-capture-closed:";

export const SPLIT_PANEL_BUILD_REPORT = "Split clock placed and photographed in both themes.";
export const SPLIT_PANEL_SETTINGS_REPORT = "Split clock capture checked while Settings open.";
export const SPLIT_PANEL_DRAWN_REPORT = "Split clock mount state verified drawn.";
export const SPLIT_PANEL_CLOSED_REPORT = "Split clock capture checked with desktop closed.";

const BUILD_GOAL = "Build, place, and capture split-clock across split-process desktop";
const SETTINGS_GOAL = "Capture split-clock while Settings hides the rails";
const DRAWN_GOAL = "Verify split-clock mount state is drawn before closing desktop";
const CLOSED_GOAL = "Capture split-clock with no desktop window open";

const SPLIT_PANEL_MANIFEST = `${JSON.stringify(
  { api: 2, title: SPLIT_PANEL_TITLE, placement: { x: "left", y: "top" } },
  null,
  2,
)}\n`;

const SPLIT_PANEL_SOURCE = [
  'import { MicroLabel, Row } from "@infinitary/ui";',
  "",
  "export default function SplitClockPanel() {",
  "  return (",
  '    <div data-split-clock="" style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>',
  "      <MicroLabel count={2}>Split clock</MicroLabel>",
  `      <Row title="${SPLIT_PANEL_TEXT}" tone="ok" trailing="09:05" />`,
  '      <Row title="Local window capture" tone="idle" trailing="both themes" />',
  "    </div>",
  "  );",
  "}",
  "",
].join("\n");

export const runWindowPanelCapture: Scenario =
  () =>
  ({ isFirstmate, wantsStream, body, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;

    if (isFirstmate) {
      if (hasToolResults) return undefined;
      const reported = latestUserTail.match(/reported on task ([\w-]+)/)?.[1];
      if (
        reported &&
        (latestUserTail.includes(SPLIT_PANEL_BUILD_REPORT) ||
          latestUserTail.includes(SPLIT_PANEL_SETTINGS_REPORT) ||
          latestUserTail.includes(SPLIT_PANEL_DRAWN_REPORT) ||
          latestUserTail.includes(SPLIT_PANEL_CLOSED_REPORT))
      ) {
        return {
          calls: [
            {
              name: "settle_task",
              args: {
                task_id: reported,
                mode: "done",
                why: "finished",
                evidence: "split-process capture check completed",
                closing_sentence: "Done.",
              },
            },
          ],
        };
      }
      if (latestUserTail.includes(SPLIT_PANEL_BUILD_MARKER)) {
        return {
          calls: [
            {
              name: "spawn_crewmate",
              args: {
                title: SPLIT_PANEL_TITLE,
                goal: BUILD_GOAL,
                user_words: SPLIT_PANEL_BUILD_MARKER,
                personal_ui: true,
              },
            },
          ],
        };
      }
      if (latestUserTail.includes(SPLIT_PANEL_SETTINGS_MARKER)) {
        return {
          calls: [
            {
              name: "spawn_crewmate",
              args: {
                title: "Capture split-clock in Settings",
                goal: SETTINGS_GOAL,
                user_words: SPLIT_PANEL_SETTINGS_MARKER,
                personal_ui: true,
              },
            },
          ],
        };
      }
      if (latestUserTail.includes(SPLIT_PANEL_DRAWN_MARKER)) {
        return {
          calls: [
            {
              name: "spawn_crewmate",
              args: {
                title: "Verify split-clock drawn mount",
                goal: DRAWN_GOAL,
                user_words: SPLIT_PANEL_DRAWN_MARKER,
                personal_ui: true,
              },
            },
          ],
        };
      }
      if (latestUserTail.includes(SPLIT_PANEL_CLOSED_MARKER)) {
        return {
          calls: [
            {
              name: "spawn_crewmate",
              args: {
                title: "Capture split-clock without desktop",
                goal: CLOSED_GOAL,
                user_words: SPLIT_PANEL_CLOSED_MARKER,
                personal_ui: true,
              },
            },
          ],
        };
      }
      return undefined;
    }

    if (body.includes(BUILD_GOAL)) {
      if (!calledTool(body, "write")) {
        return {
          calls: [
            {
              name: "write",
              args: { path: `${SPLIT_PANEL_ID}/manifest.json`, content: SPLIT_PANEL_MANIFEST },
            },
            {
              name: "write",
              args: { path: `${SPLIT_PANEL_ID}/panel.tsx`, content: SPLIT_PANEL_SOURCE },
            },
          ],
        };
      }
      if (!calledTool(body, "place_panel")) {
        return { calls: [{ name: "place_panel", args: { id: SPLIT_PANEL_ID } }] };
      }
      if (!calledTool(body, "capture_panel")) {
        return { calls: [{ name: "capture_panel", args: { id: SPLIT_PANEL_ID } }] };
      }
      if (!calledTool(body, "report")) {
        return { calls: [{ name: "report", args: { text: SPLIT_PANEL_BUILD_REPORT } }] };
      }
      return { text: "done" };
    }

    if (body.includes(SETTINGS_GOAL)) {
      if (!calledTool(body, "capture_panel")) {
        return { calls: [{ name: "capture_panel", args: { id: SPLIT_PANEL_ID } }] };
      }
      if (!calledTool(body, "report")) {
        return { calls: [{ name: "report", args: { text: SPLIT_PANEL_SETTINGS_REPORT } }] };
      }
      return { text: "done" };
    }

    if (body.includes(DRAWN_GOAL)) {
      if (!calledTool(body, "place_panel")) {
        return { calls: [{ name: "place_panel", args: { id: SPLIT_PANEL_ID } }] };
      }
      if (!calledTool(body, "report")) {
        return { calls: [{ name: "report", args: { text: SPLIT_PANEL_DRAWN_REPORT } }] };
      }
      return { text: "done" };
    }

    if (body.includes(CLOSED_GOAL)) {
      if (!calledTool(body, "capture_panel")) {
        return { calls: [{ name: "capture_panel", args: { id: SPLIT_PANEL_ID } }] };
      }
      if (!calledTool(body, "report")) {
        return { calls: [{ name: "report", args: { text: SPLIT_PANEL_CLOSED_REPORT } }] };
      }
      return { text: "done" };
    }

    return undefined;
  };
