import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { background } from "../background";
import { HeldHelpers } from "../claude/heldHelpers";
import { errorText } from "../personal/errorText";
import { pathExists } from "../plainFs";
import type { PlacedTasks } from "./placedTasks";
import type { SessionHost } from "./sessionHost";

/**
 * A computer that runs work's own pass over the helpers its Claude folders
 * still hold (`HeldHelpers`), started in the background. That it finished is
 * a file in the computer's data folder (docs/saved-data/helpers-kept.md).
 */
export function startHeldHelpersThere(options: {
  dataDir: string;
  tasks: Pick<PlacedTasks, "list" | "folders">;
  claudeDirs: () => readonly string[];
  host: Pick<SessionHost, "betweenOrders">;
  log: (line: string) => void;
}): HeldHelpers {
  const { dataDir, tasks, claudeDirs, host, log } = options;
  const finished = join(dataDir, "helpers-kept.json");
  const held = new HeldHelpers({
    tasks: () => tasks.list(),
    sessionsOf: (task) => tasks.folders(task).sessions,
    claudeDirs,
    done: () => pathExists(finished),
    finished: () => writeFile(finished, "{}\n", { mode: 0o600 }),
    inTurn: (task, work) => host.betweenOrders(task, work),
    log,
  });
  background.start(
    "keep-held-helpers",
    // i18n-exempt: a line in this computer's own log, read in English like its others
    held.run().catch((error) => log(`could not keep the helpers held: ${errorText(error)}`)),
  );
  return held;
}
