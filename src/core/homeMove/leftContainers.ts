import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { STEPPED_DOWN_CHARS, STEPPED_DOWN_LINES, type SteppedDown } from "@shared/devices";
import { type Said, saidLine, saidSchema, wordedLine } from "@shared/i18n/said";
import { cutText } from "@shared/textCut";
import { worktreesDirOf } from "@shared/work";
import { z } from "zod";
import { endEveryContainer } from "../environments/computerEnvironments";
import { containerOwner } from "../environments/environmentFolders";
import { besideCopy, containerStays, type KeptContainer } from "../environments/keptContainers";
import {
  type StayingContainer,
  stayingIn,
  type TaskEnvironmentsOptions,
} from "../environments/taskEnvironments";
import type { HandOverJournal } from "./handOverJournal";

/**
 * The containers of a computer's tasks as its first mate changes, for the one
 * that steps down and for a work service whose tasks go to the first mate
 * that arrives (docs/worker-environments.md, "When the first mate changes").
 * Nothing closes these afterwards, so what only they hold comes into each
 * task's folders while those are still where their records name them, and the
 * person is told of each that stays with the rest.
 */
type Ending = {
  /** Where the scripts that bring a container's work out are (`shippedIn`). */
  resourcesDir: string;
  hostOf?: TaskEnvironmentsOptions["hostOf"];
};

/** What the work service's containers still held as the first mate took its work over, until Activity said it. */
const CONTAINERS_LEFT_FILE = "containers-left.json";
const leftSchema = z.array(saidSchema);

/**
 * Ends the containers of the work service whose work the first mate at
 * `homeData` takes over, before any of its tasks' folders moves. A note there
 * names each that stays (`containersLeftToTell`), and goes with an undo.
 */
export async function endHandedOverContainers(
  options: Ending & {
    workDir: string;
    homeData: string;
    journal: HandOverJournal;
    log: (line: string) => void;
  },
): Promise<void> {
  const { workDir, homeData, journal, ...rest } = options;
  const { staying } = await endEveryContainer({ ...rest, dataDir: workDir });
  if (!staying?.length) return;
  const each = staying.map(async (one) =>
    containerStays(await besideCopy(one, worktreesDirOf(workDir))),
  );
  journal.write(
    join(homeData, CONTAINERS_LEFT_FILE),
    `${JSON.stringify(await Promise.all(each))}\n`,
  );
}

/** What `endHandedOverContainers` left for Activity to say, none once it is said (`forgetContainersLeft`). */
export async function containersLeftToTell(homeData: string): Promise<Said[]> {
  try {
    return leftSchema.parse(
      JSON.parse(await readFile(join(homeData, CONTAINERS_LEFT_FILE), "utf8")),
    );
  } catch {
    return [];
  }
}

export const forgetContainersLeft = (homeData: string): Promise<void> =>
  rm(join(homeData, CONTAINERS_LEFT_FILE), { force: true });

/** The longest title a stepped-down computer keeps (`steppedDownSchema`). */
const TASK_CHARS = 160;

/** In words, with what it holds cut so that the folder it names still fits. */
function inWords(one: KeptContainer): string {
  const worded = (each: KeptContainer) => wordedLine(saidLine(containerStays(each)));
  const line = worded(one);
  const over = line.length - STEPPED_DOWN_CHARS;
  if (over <= 0 || !one.holds) return line;
  return worded({
    ...one,
    holds: `${cutText(one.holds, Math.max(1, one.holds.length - over - 1))}…`,
  });
}

/**
 * Ends the containers of a first mate that stepped down, whose record is
 * still in `userData`. `keep` takes what its window says of the step-down
 * with a line for each that stays: first for every one that may, so that a
 * quit meanwhile leaves none unnamed, then for those that do. Answers those
 * lines, for a run with no window.
 */
export async function endSteppedDownContainers(
  options: Ending & {
    userData: string;
    steppedDown: SteppedDown;
    keep: (steppedDown: SteppedDown) => void;
    titleOf: (taskId: string) => string | undefined;
    log: (line: string) => void;
  },
): Promise<string[]> {
  const { userData, steppedDown, keep, titleOf, ...rest } = options;
  const tasksDir = join(userData, "crewmates");
  const tell = async (staying: readonly StayingContainer[]) => {
    const lines = await Promise.all(
      staying.map(async (one) => ({
        task: cutText(titleOf(one.taskId) ?? one.taskId, TASK_CHARS),
        at: steppedDown.at,
        text: cutText(inWords(await besideCopy(one, worktreesDirOf(userData))), STEPPED_DOWN_CHARS),
      })),
    );
    keep({
      ...steppedDown,
      lines: [...lines, ...steppedDown.lines].slice(0, STEPPED_DOWN_LINES),
    });
    return lines.map(({ text }) => text);
  };
  const before = await stayingIn(tasksDir, containerOwner(userData));
  await tell(before);
  const { staying } = await endEveryContainer({ ...rest, dataDir: userData, tasksDir });
  return tell(staying ?? before);
}
