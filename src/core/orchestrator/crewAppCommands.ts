import { SERVES_APP_COMMANDS } from "../placed/placedSpecs";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { CrewmateSpec } from "./crewSession";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

type Reach = Pick<CrewSupervisorOptions, "taskCommands" | "machines">;

/** Where a crewmate runs the app's commands: its shell, or its command tool. */
export type AppCommandsCarrier = "shell" | "tool";

/**
 * Where a crewmate runs the app's commands (docs/axi-commands.md, "Served as
 * commands"): in its shell where a task channel grants them, here by this
 * Mac's channel or there by a computer that lists the change and supports task
 * commands independently of its browser; otherwise through its command tool
 * over the tools it holds ("With no task channel"). An unsafe data reader has
 * no shell, so it is served only the tool. A computer that can serve neither
 * is refused at its open as behind (`appCommandsRefusal`).
 */
export function appCommandsCarrier(
  reach: Reach,
  crewmate: Pick<CrewmateSpec, "machineId" | "fenced">,
): AppCommandsCarrier {
  if (crewmate.fenced) return "tool";
  if (crewmate.machineId === LOCAL_MACHINE_ID)
    return reach.taskCommands?.grantAppTools !== undefined ? "shell" : "tool";
  const machines = reach.machines;
  return machines?.keepsTaskCommands?.(crewmate.machineId) === true &&
    machines.listsChange?.(crewmate.machineId, SERVES_APP_COMMANDS) === true
    ? "shell"
    : "tool";
}

/** The crewmate as its session opens, naming its command tool where no shell carries its commands. */
export function withAppCommands(reach: Reach, crewmate: CrewmateSpec): CrewmateSpec {
  return appCommandsCarrier(reach, crewmate) === "tool"
    ? { ...crewmate, appCommandTool: true }
    : crewmate;
}
