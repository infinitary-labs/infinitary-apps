import { join } from "node:path";
import { RUNTIME_APPS } from "@shared/runsIn";
import { type Said, said } from "../../shared/i18n/said";
import { pathExists } from "../workspace/worktreeLink";
import type { StayingContainer } from "./taskEnvironments";

/** A container that stays with work only it may hold, and the working copy that stays with it, unless that is `gone`. */
export type KeptContainer = Omit<StayingContainer, "taskId" | "copy"> & {
  folder: string;
  gone?: true;
};

/** One that stays, with its task's working copy: in `worktreesDir`, or where a hand-over left it. */
export async function besideCopy(
  { taskId, copy, ...one }: StayingContainer,
  worktreesDir: string,
): Promise<KeptContainer> {
  const own = join(worktreesDir, taskId);
  if (await pathExists(own)) return { ...one, folder: own };
  if (copy && (await pathExists(copy))) return { ...one, folder: copy };
  return { ...one, folder: own, gone: true };
}

/** Where a container is that stays, why, and the working copy that stays with it. */
export function containerStays({ at, holds, folder, gone }: KeptContainer): Said {
  if (!at) return said("devicesTerminalContainerUnknown", { folder });
  const container = { name: at.name, app: RUNTIME_APPS[at.runtime] };
  // What had come out went with that folder, so only the container has the work.
  if (gone)
    return holds
      ? said("devicesTerminalContainerHoldsAlone", { ...container, holds })
      : said("devicesTerminalContainerAlone", container);
  const where = { ...container, folder };
  return holds
    ? said("devicesTerminalContainerHolds", { ...where, holds })
    : said("devicesTerminalContainerUnread", where);
}
