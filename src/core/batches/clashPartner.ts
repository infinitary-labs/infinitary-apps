import type { BatchMember } from "@shared/batches";
import type { OwnWork } from "@shared/ownWork";
import { clashesOnto } from "./combine";
import { halved } from "./halved";
import type { OwnEdits } from "./ownEdits";

/**
 * The change of `chain`, the open batch's and then the tip's in commit order, that a change left
 * out for a clash clashes with, found by halving over the chain's commits (docs/forge.md, "The
 * waiting batch's tip"). Undefined when it clashes with none of them, as one that clashes only
 * with the branch work goes into.
 */
export async function clashPartner(input: {
  repoDir: string;
  work: OwnWork;
  /** Whether it was built on a batch version itself, beyond the version of the change under it. */
  onBatch: boolean;
  chain: readonly BatchMember[];
  /** What the chain's first commit stands on. */
  root: string;
  regenerates: boolean;
  edits: OwnEdits;
}): Promise<BatchMember | undefined> {
  const { repoDir, work, chain, root, regenerates } = input;
  const whole = (ours: string) => clashesOnto(repoDir, ours, work, regenerates);
  const last = chain.at(-1);
  if (!last) return undefined;
  if (!input.onBatch && !(await whole(root)))
    return (await whole(last.commit)) ? halved(chain, ({ commit }) => whole(commit)) : undefined;
  // It clashes with what the chain stands on too, or was built on some of the chain's changes, so
  // the chain's versions say nothing of which change it clashes with: its own edits do, read
  // against those of each run of changes its version does not hold, whose lines it edited.
  const own = { head: work.commit, start: `${work.commit}^` };
  const holds = work.on?.members ?? [];
  let start = root;
  let run: BatchMember[] = [];
  const clashing = async () => {
    const from = start;
    const clashes = ({ commit }: BatchMember) =>
      input.edits.clash({ head: commit, start: from }, own);
    const end = run.at(-1);
    return end && (await clashes(end)) ? halved(run, clashes) : undefined;
  };
  for (const member of chain) {
    if (!holds.some((held) => held.taskId === member.taskId && held.head === member.head)) {
      run.push(member);
      continue;
    }
    const found = await clashing();
    if (found) return found;
    start = member.commit;
    run = [];
  }
  return clashing();
}
