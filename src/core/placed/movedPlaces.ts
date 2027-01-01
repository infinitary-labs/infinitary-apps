import { contractChange, listsChange } from "@core/connection/contractChanges";
import type { LoadPlace } from "@shared/load";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD, type ContainerRuntime, containerRuntimeSchema } from "@shared/runsIn";
import type { MoveEnding } from "@shared/workStay";
import type { InboxStore } from "../storage/inboxStore";
import { followsBuilder } from "../tasks/reviewFollows";
import type { TaskService } from "../tasks/taskService";

/** A computer takes back places its home gives after a move (`load-moved-places.md`). */
export const LOAD_MOVED_PLACES = contractChange("load-moved-places");

/** Whether a computer's listed changes take places back after a move. */
export function takesPlaces(changes: readonly string[] | undefined): boolean {
  return listsChange(changes, LOAD_MOVED_PLACES);
}

/**
 * The places of heavy runs that left a line for their task's move, from the
 * move's end until the line where the task continues holds them
 * (docs/heavy-runs.md, "A task that moves"). The task record keeps each place
 * (`WorkShape.line_places`) from when the home hears the run left; at the
 * move's end, or once the move begins to wait for the task's review at its
 * safe pause, every one goes to the computer the task runs on, and the
 * crewmate is woken once with what left and where it runs. The home's own
 * line takes its places on each pass, another computer's in the next
 * `inf:computer:load` order, sent at once.
 */
export class MovedPlaces {
  constructor(
    private readonly options: {
      tasks: Pick<TaskService, "get" | "placement">;
      inbox: Pick<InboxStore, "enqueueOnce">;
      /** A computer by the name Devices gives it, `this-mac` for the home's own. */
      computerName: (computer: string) => string;
      /** Sends that computer's order now, `this-mac` for the home's own line, so its places go at once. */
      resend?: (computer: string) => void;
      /**
       * Whether the task's crewmate takes a turn on its own for what waits on
       * its lane: not in the backlog, stopped, or on a held lane, where the
       * wake waits for words sent to it and never tells it to carry on.
       */
      goesOn?: (taskId: string) => boolean;
    },
  ) {}

  /**
   * The task's move ended, as its one written ending says (`MoveEnding`):
   * its places go to where it runs now, and its crewmate hears it once,
   * naming each run whose place waits for it. A second telling of the same
   * ending does nothing.
   */
  moveEnded(taskId: string, end: MoveEnding): void {
    const record = this.options.tasks.get(taskId);
    if (!record) return;
    const places = record.shape?.line_places ?? [];
    // A review on its way to where its builder went waits for the builder's
    // next report there: with no runs to name, the restart words that ride
    // that turn tell it that it moved, and a try that did not land asks again
    // (docs/helper/review-goes-along.md).
    if (followsBuilder(record) && places.length === 0) return;
    this.give(
      taskId,
      end.outcome !== "landed"
        ? {
            stayed: {
              to: this.options.computerName(end.to),
              ...(end.reason ? { reason: end.reason } : {}),
            },
          }
        : end.from === CLOUD
          ? { offCloud: { runsIn: runtimeOf(record.runsIn) } }
          : {},
      `computer-move-ended:${end.move}`,
    );
  }

  /**
   * The task's waiting move now waits for its independent review, found
   * unable to go at its safe pause (`ComputerMove.reviewStays`): the task no
   * longer leaves its line, so the places of runs that left it go back there,
   * and its crewmate hears it once, as at a move's end, with or without runs:
   * a run refused while the move waited was told to wait for this wake.
   */
  moveHeld(taskId: string, at: number, reason: string): void {
    const move = this.options.tasks.get(taskId)?.shape?.computer_move;
    if (!move) return;
    this.give(
      taskId,
      { stayed: { to: this.options.computerName(move.to), reason, waits: true } },
      `computer-move-held:${at}`,
    );
  }

  private give(
    taskId: string,
    how: {
      stayed?: { to: string; reason?: string; waits?: true };
      offCloud?: { runsIn: ContainerRuntime | null };
    },
    once: string,
  ): void {
    const record = this.options.tasks.get(taskId);
    if (!record || (record.status !== "open" && record.status !== "active")) return;
    const here = record.deviceId ?? RUNS_ON_THIS_MAC;
    const place = record.runsIn === CLOUD && !record.deviceId ? CLOUD : here;
    const places = record.shape?.line_places ?? [];
    const woken = this.options.inbox.enqueueOnce(taskId, {
      facts: {
        kind: "computer-move-ended",
        computer: this.options.computerName(place),
        ...how,
        runs: places.map((place) => ({
          processors: place.demand.cpu,
          memoryMib: Math.round(place.demand.memoryBytes / 1024 ** 2),
        })),
        ...(this.options.goesOn?.(taskId) ? { goesOn: true as const } : {}),
      },
      once,
    });
    // Told already: a later telling of the same end moves nothing again.
    if (woken === null || places.length === 0) return;
    this.options.tasks.placement.linePlacesDue(taskId, here);
    this.options.resend?.(here);
  }
}

/** The container app a saved Runs in names, or null for a working copy on the computer. */
function runtimeOf(runsIn: unknown): ContainerRuntime | null {
  return containerRuntimeSchema
    .nullable()
    .catch(null)
    .parse(runsIn ?? null);
}

type PlaceTasks = Pick<TaskService, "listActiveWithLinePlaces" | "placement">;

/**
 * The places due on that computer's line, null for the home's own, as lengths
 * read at `now` on the home's wall clock. A task moving again keeps its places
 * until that move ends, which sends them where it continues, or waits for
 * its review, which gives them back where it runs.
 */
export function placesDueOn(
  tasks: PlaceTasks,
  computerId: string | null,
  now: number,
): LoadPlace[] {
  const there = computerId ?? RUNS_ON_THIS_MAC;
  return tasks.listActiveWithLinePlaces().flatMap((record) => {
    const move = record.shape?.computer_move;
    // One that waits for its review no longer leaves its line (`reviewHoldsMove`).
    if ((move?.phase === "waiting" && !move.reviewStays) || move?.phase === "moving") return [];
    return (record.shape?.line_places ?? []).flatMap((place) =>
      place.due === there
        ? [
            {
              id: place.id,
              taskId: record.id,
              demand: place.demand,
              waitedMs: Math.max(0, now - (place.joined ?? place.left)),
              ...(place.windowUsedMs === undefined ? {} : { windowUsedMs: place.windowUsedMs }),
            },
          ]
        : [],
    );
  });
}

/** A line holds these places, or they cannot go to it: they leave their tasks. */
export function placesHeld(tasks: PlaceTasks, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const named = new Set(ids);
  for (const record of tasks.listActiveWithLinePlaces()) {
    const mine = (record.shape?.line_places ?? []).filter((place) => named.has(place.id));
    if (mine.length > 0)
      tasks.placement.linePlacesGiven(
        record.id,
        mine.map((place) => place.id),
      );
  }
}
