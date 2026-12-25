import { RUNS_ON_THIS_MAC } from "@shared/repos";
import type { ComputerResourcesView } from "@shared/resources";
import type { AutomaticPlacement } from "../placed/automaticPlacement";
import { WaitingMoves } from "../placed/waitingMoves";
import type { WorkDevices } from "../placed/workDevices";
import { hoursOpen } from "../placed/workHours";
import type { TaskService } from "../tasks/taskService";
import type { CrewSupervisor } from "./crewSupervisor";
import { keptOn } from "./lineKeep";

/** The reach of the app's own moves for a wait into the crew (docs/heavy-runs.md, "Waiting work that moves"). */
export function waitingMovesOf(options: {
  tasks: TaskService;
  crew: Pick<CrewSupervisor, "placement" | "moves">;
  automatic: Pick<AutomaticPlacement, "hoursOf" | "moveTarget">;
  work: Pick<WorkDevices, "inReach" | "takesCurrentWork">;
  snapshot: () => ComputerResourcesView;
}): WaitingMoves {
  const { tasks, crew, automatic, work } = options;
  const kept = keptOn(tasks);
  return new WaitingMoves({
    now: Date.now,
    snapshot: options.snapshot,
    takesWork: (computerId) => work.inReach(computerId) && work.takesCurrentWork(computerId),
    inHours: (computerId) => hoursOpen(automatic.hoursOf(computerId), Date.now()),
    task: (taskId) => tasks.get(taskId),
    active: () => tasks.listActive(),
    automatic: (record) => crew.placement.followsAutomatic(record),
    kept: (record) => kept(record.id, record.deviceId ?? null),
    movable: (record) => !crew.moves.eligibility.moveBlocker(record),
    clear: (record) => crew.moves.eligibility.moveWouldWaitFor(record.id).length === 0,
    able: async (record, to) => {
      const idOf = (computerId: string | null) => computerId ?? RUNS_ON_THIS_MAC;
      const read = await crew.moves.readMoveOptions(
        record.id,
        new Set(to.map(({ computerId }) => idOf(computerId))),
      );
      if (!read.ok) return [];
      const able = new Set(
        read.destinations.filter(({ unavailable }) => !unavailable).map(({ id }) => id),
      );
      return to.filter(({ computerId }) => able.has(idOf(computerId)));
    },
    choose: (record, to) => automatic.moveTarget(record, to),
    asked: (taskId, demand) => tasks.placement.waitMoveAsked(taskId, demand),
    move: (taskId, to, waited) =>
      crew.moves.requestComputerMove(
        taskId,
        to ?? RUNS_ON_THIS_MAC,
        "firstmate",
        [],
        false,
        undefined,
        { waited },
      ),
  });
}
