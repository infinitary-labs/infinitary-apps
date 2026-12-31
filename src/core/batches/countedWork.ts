import type { OwnEarlierAt } from "@shared/workCopies";
import type { ApprovedVersion } from "../workspace/stackedBase";
import { type OwnWorkRead, ownWorkOf } from "./ownWork";

/** The counted change among the changes of a batch version, whose tasks nobody names here. */
const OWN = "own";

/**
 * A change's own work where no batch record is at hand, as on another computer or before its
 * version was offered: worked out as the offer does (`ownWorkOf`) from what the home names, the
 * batch versions it may be built on (`batchBases`), which of their changes are its own earlier
 * versions (`ownEarlier`) and the versions merge approvals of other tasks cover.
 */
export function countedWork(input: {
  repoDir: string;
  head: string;
  main: string;
  approved: readonly ApprovedVersion[];
  batchBases: readonly string[];
  ownEarlier: readonly OwnEarlierAt[];
}): Promise<OwnWorkRead> {
  const { batchBases, ownEarlier, approved, ...at } = input;
  const carried = new Map(ownEarlier.map((entry) => [entry.version, entry]));
  return ownWorkOf({
    ...at,
    taskId: OWN,
    versions: [...new Set(batchBases)].map((head) => {
      const own = carried.get(head);
      // One that carried nothing of this change is left out whole, whatever it carried.
      if (!own) return { head, members: [], landed: true };
      const members = Array.from({ length: own.changes }, (_, place) => ({
        taskId: own.places.includes(place) ? OWN : `${head} ${place}`,
        head,
      }));
      return { head, members };
    }),
    approved: approved.map((version) => ({ ...version, taskId: version.head })),
    // What a batch carried is the home's to judge at the offer: here it only leaves the count.
    stands: ({ taskId }) => taskId !== OWN,
  });
}
