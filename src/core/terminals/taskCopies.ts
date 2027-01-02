import { said, saidPart } from "@shared/i18n/said";
import type { TaskWorkingCopy, TerminalTask } from "@shared/personTerminals";
import { runsInLabel } from "@shared/runsInWords";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import type { PlacedSessions } from "../placed/placedSessions";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";

/** A working copy and the task it is of. */
export type TaskCopy = TaskWorkingCopy & { task: TerminalTask };
/** Why a task's terminals end though nobody ended them. */
export type LeftBy = "closed" | "moved";

/** What the home's terminals ask of its tasks (docs/terminals.md, "In a task's working copy"). */
export type TerminalTasks = {
  /** Where an open task works, or undefined while it has no working copy of its own. */
  copyOf: (taskId: string) => TaskCopy | undefined;
  copies: () => TaskCopy[];
  /** The task, open or closed, that a folder on a computer is the working copy of. */
  at: (computer: string, folder: string) => TerminalTask | undefined;
  /** How the task left that computer, or undefined while it works there. */
  left: (taskId: string, computer: string) => LeftBy | undefined;
  /** The record and the task's crewmate hear that a terminal opened there, once however often this is asked. */
  opened: (taskId: string, terminal: { run: string; computer: string; device?: string }) => void;
};

/**
 * The home's tasks as its terminals read them. A copy on another computer is
 * the folder that computer's roster names; one in a container, a guest or a
 * cloud sandbox names what it runs in and no folder.
 */
export function terminalTasks({
  tasks,
  placed,
  nameOf,
  tell,
}: {
  tasks: TaskService;
  placed: Pick<PlacedSessions, "copyFolder">;
  nameOf: (computer: string) => string;
  /** Its crewmate reads the fact at its next turn. */
  tell: (taskId: string, computer: string) => void;
}): TerminalTasks {
  const copyOf = (record: TaskRecord | undefined): TaskCopy | undefined => {
    if (record?.kind !== "work" || !record.startedAt || TaskService.isClosed(record))
      return undefined;
    if (record.shape?.unsafe_data_reader) return undefined;
    const computer = computerOf(record);
    const copy = { task: taskNamed(record), computer, name: nameOf(computer) };
    const runsIn = tasks.placement.runsInOf(record.id);
    if (runsIn) return { ...copy, runsIn: runsInLabel(runsIn) };
    if (record.deviceId) {
      const folder = placed.copyFolder(record.deviceId, record.id);
      return folder ? { ...copy, folder } : copy;
    }
    // Work in a project's own folder has no copy beside it.
    const folder = record.worktreeDir || (record.shape?.in_place ? record.repoDir : "");
    return folder ? { ...copy, folder } : undefined;
  };
  return {
    copyOf: (taskId) => copyOf(tasks.get(taskId)),
    copies: () => tasks.listLive().flatMap((record) => copyOf(record) ?? []),
    at: (computer, folder) => {
      if (computer === TERMINAL_HOME_ID) {
        const record = tasks.listLive().find(({ worktreeDir }) => worktreeDir === folder);
        return record && taskNamed(record);
      }
      // Another computer names each working copy by its task's id, which tells them until its roster does.
      const id = folder.split(/[\\/]/).at(-1) ?? "";
      const record = id ? tasks.get(id) : undefined;
      const known = record && placed.copyFolder(computer, id);
      return record?.kind === "work" && (known === undefined || known === folder)
        ? taskNamed(record)
        : undefined;
    },
    left: (taskId, computer) => {
      const record = tasks.get(taskId);
      if (!record || TaskService.isClosed(record)) return "closed";
      return computerOf(record) === computer ? undefined : "moved";
    },
    opened: (taskId, { run, computer, device }) => {
      const noted = tasks
        .eventsOfKinds(taskId, ["note"])
        .some(({ data }) => data?.terminal === run);
      if (noted) return;
      tasks.note(
        taskId,
        said("recordNoteTerminalOpened", {
          computer,
          where: device ? saidPart("feedTerminalFrom", { name: device }) : "",
        }),
        { news: true, actor: "captain", data: { terminal: run } },
      );
      tell(taskId, computer);
    },
  };
}

const computerOf = (record: Pick<TaskRecord, "deviceId">): string =>
  record.deviceId ?? TERMINAL_HOME_ID;

function taskNamed(record: TaskRecord): TerminalTask {
  return { id: record.id, key: record.key || record.id, title: record.shortTitle ?? record.title };
}
