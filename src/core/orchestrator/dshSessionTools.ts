import { encode } from "@toon-format/toon";
import { Type } from "typebox";
import { type DshSessionStartDeps, startDshSession } from "../dsh/dshSessionStart";
import { PERSONAL_WORKSPACE_NAME } from "../paths";
import type { ProjectFolderOf } from "../pi/projectReadTools";
import { boundTool } from "../session/tools";

/**
 * The first mate's `start_dsh_session` tool: a new DeepSeek Harness session
 * on this computer, running on DSH's own harness and tools (not an
 * Infinitary crewmate), started with a prompt in a project's folder. It is
 * a normal DSH session: it shows in DeepSeek Harness's own session list and,
 * while its turn runs, on the orbit.
 */

export const START_DSH_SESSION_TOOL = "start_dsh_session";

/** A DSH route from what the first mate wrote: a dsh model's key (`dsh/<provider>/<model>`) or the route itself. */
function routeInput(model: string | undefined): string | undefined {
  const text = model?.trim();
  if (!text) return undefined;
  return text.startsWith("dsh/") ? text.slice("dsh/".length) : text;
}

export function createDshSessionTool(lookup: ProjectFolderOf, deps: DshSessionStartDeps = {}) {
  return boundTool({
    name: START_DSH_SESSION_TOOL,
    label: "Start a DeepSeek Harness session",
    // i18n-exempt: served to the first mate in English
    description: [
      "Start a new DeepSeek Harness session on this computer with a prompt.",
      "It runs on DeepSeek Harness's own harness and tools, not as an Infinitary crewmate: no task, no card, no Infinitary tools, and its work is not followed here - the captain reads it in DeepSeek Harness.",
      "Use it when the captain asks to start a DeepSeek Harness session, or wants work done by DeepSeek Harness itself rather than by a crewmate.",
      "The session shows in DeepSeek Harness's session list and on the orbit while its turn runs. Its prompt is the session's first message; give the project it runs in, and a DSH model only when the captain names one.",
    ].join(" "),
    parameters: Type.Object({
      prompt: Type.String({
        description: "The first message of the new session: what it is asked to do",
      }),
      project: Type.Optional(
        Type.String({
          description: "The project's repo id or name the session runs in",
        }),
      ),
      model: Type.Optional(
        Type.String({
          description: "A dsh model's key or its route, provider/model",
        }),
      ),
    }),
    run: async ({ prompt, project, model }) => {
      const text = prompt.trim();
      // i18n-exempt: a refusal served to the first mate
      if (!text) throw new Error("A DeepSeek Harness session needs a prompt.");
      let cwd: string;
      let folder: string | undefined;
      if (project !== undefined && project.trim() !== "") {
        const found = lookup(project);
        // i18n-exempt: a refusal served to the first mate
        if (!found)
          throw new Error(
            `No project "${project}"; name one by its repo id from the context block or its name.`,
          );
        cwd = found.path;
        folder = found.name;
      } else {
        const personal = lookup(PERSONAL_WORKSPACE_NAME);
        // i18n-exempt: a refusal served to the first mate
        if (!personal)
          throw new Error(
            "No project named and no personal workspace to start the session in; give the project.",
          );
        cwd = personal.path;
        folder = personal.name;
      }
      const started = await startDshSession({ prompt: text, cwd, model: routeInput(model) }, deps);
      return {
        text: encode({
          session_id: started.id,
          title: started.title ?? "(untitled yet)",
          project: folder ?? cwd,
          model: started.model,
          status: "started: its first turn runs in DeepSeek Harness now",
        }),
      };
    },
  });
}
