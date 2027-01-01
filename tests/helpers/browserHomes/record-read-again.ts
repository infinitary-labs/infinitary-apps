import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

/** Idle tasks whose records a window controlling this home opens, and the one the last is part of. */
const TASKS = [
  { id: "chart-harbour", title: "Chart the harbour", goal: "Chart it before the spring tide." },
  { id: "sound-channel", title: "Sound the channel", goal: "Note the depth at each buoy." },
  { id: "survey-coast", title: "Survey the coast", goal: "Chart the coast from the cape." },
  { id: "light-beacon", title: "Light the beacon", goal: "Light it at dusk each day." },
  { id: "mend-nets", title: "Mend the nets", goal: "Mend each net by the first herring." },
  {
    id: "coil-ropes",
    title: "Coil the ropes",
    goal: "Coil each rope sunwise on the quay, cut out the worn lengths and whip both ends, then hang the coils in the loft by length with the longest nearest the door. List the ones too short to use again, say which boats they came off, and leave the list with the harbour office before the spring tide, so that the new rope is ordered in time.",
  },
  { id: "stow-sails", title: "Stow the sails", goal: "Dry each sail before it is stowed." },
  { id: "tar-hull", title: "Tar the hull", goal: "Tar it from the keel up at low water." },
  { id: "splice-lines", title: "Splice the lines", goal: "Splice each mooring line's worn end." },
  { id: "fell-spars", title: "Fell the spars", goal: "Fell two spars before the sap rises." },
  { id: "caulk-seams", title: "Caulk the seams", goal: "Caulk each seam below the waterline." },
  {
    id: "drive-piles",
    title: "Drive the piles",
    goal: "Drive the quay's new piles at slack tide.",
  },
  {
    id: "mark-shoals",
    title: "Mark the shoals",
    goal: "Buoy each shoal.",
    parentId: "survey-coast",
  },
] as const;

/** The reads with arguments a record sends. */
export const asked: HomeRead[] = TASKS.map(({ id }) => ["inf:tasks:detail", [id]]);

export default function seed(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    for (const task of TASKS) seedTask(tasks, { ...task, status: "idle" });
  } finally {
    db.close();
  }
}
