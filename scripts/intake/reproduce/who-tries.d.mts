import type { CannotTry, LabDigest } from "./list.mjs";
import type { LabOff } from "./lab.mjs";
import type { LabEntry } from "./settle.mjs";
/** Why a bug is the crew's: what GitHub lacks to try it, how its try ended, or what kept one from ending. */
export type CrewWhy = CannotTry | Exclude<LabEntry["status"], "reproduced"> | "off" | "late" | "unlabeled";
export type GitHubTries = { by: "github"; startBy: string; crewFrom: string; onMac?: true };
export type CrewTries = { by: "crew"; why: CrewWhy; from: string; onMac?: true };
/** Who tries a bug, as the hand-off's index holds it. */
export type Tries = GitHubTries | CrewTries | { by: "nobody" };
/** The same as a round finds it: a bug no hand-off named yet has no `startBy`, and one with no label no `from`. */
export type TriesNow = Omit<GitHubTries, "startBy"> & { startBy?: string } | Omit<CrewTries, "from"> & { from: string | null } | { by: "nobody" };
export function whoTries(input: {
  number: number;
  known: { actAt: string; digest: Partial<LabDigest> } | undefined;
  labeledAt: string;
  tags?: string[] | null;
  lab?: { off: LabOff; entries: Pick<LabEntry, "number" | "actAt" | "status">[] } | null;
  before?: Tries;
  now: number;
}): Tries;
