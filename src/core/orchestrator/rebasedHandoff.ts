import { type Forge, ForgeBaseMoved, type ForgeChange, type ForgePull } from "../forge";
import type { MergeAttempt } from "./changeMerge";
import { leasedRebase, RebaseRefused, RebaseUncertain } from "./leasedRebase";
import type { MergeBoundary, MergeGuard } from "./mergeOutcome";

/** The host proves the request's source is the project's own: GitLab names another project `gitlab-project:<id>`. */
const OTHER_PROJECT = "gitlab-project:";

/**
 * A task's own change the host reads as behind, still at the approved
 * version and sourced from the project itself: the only change the app
 * rebases. Anything else keeps its existing repair path.
 */
export function rebaseEligible(
  forge: Forge,
  pull: ForgePull,
  head: string,
  repoDir: string | undefined,
): boolean {
  return (
    forge.rebasesBehind === true &&
    repoDir !== undefined &&
    pull.readiness === "behind" &&
    pull.headSha === head &&
    pull.base !== undefined &&
    pull.headRepo !== undefined &&
    !pull.headRepo.startsWith(OTHER_PROJECT)
  );
}

/**
 * Rebase a task's own change in a scratch checkout and update its branch
 * with a lease on the approved version (`leasedRebase`), then hand the new
 * version to the crewmate. The approval's last look and the attempt it
 * records come before the write; an outcome that is not known keeps the
 * attempt (`stop: "outcome"`), so nothing sends the rebase a second time.
 * The approval and the checks cover the old version: nothing merges the new
 * one until the crewmate has declared the repair and its checks pass
 * (docs/forge.md, "A merge request behind its target").
 *
 * `recorded` is a merge request that already left under this approval (the
 * 405 path): its attempt exists, so the look records nothing more.
 */
export type RebaseContext = {
  forge: Forge;
  change: ForgeChange;
  /** The project's folder, set only for the task's own change. */
  repoDir: string | undefined;
  pullOf(forge: Forge, number: number): Promise<ForgePull>;
  guard: MergeGuard | undefined;
  boundary: MergeBoundary | undefined;
  rebase?: typeof leasedRebase;
};

/** What a rebase of the task's own change needs, read from the merge in flight. */
export function rebaseContext(
  context: {
    pullOf(forge: Forge, number: number): Promise<ForgePull>;
    options: { rebase?: typeof leasedRebase };
  },
  fields: Omit<RebaseContext, "pullOf" | "rebase">,
): RebaseContext {
  return {
    ...fields,
    pullOf: (forge, number) => context.pullOf(forge, number),
    rebase: context.options.rebase,
  };
}

/** The project's folder, where this Mac's git reads a task's branch; undefined when it is unavailable. */
export function rebaseHome(
  context: {
    projectDir(repoId: string | null | undefined, repoDir: string | null | undefined): string;
  },
  record: { repoId?: string | null; repoDir?: string | null },
): string | undefined {
  try {
    return context.projectDir(record.repoId, record.repoDir);
  } catch {
    return undefined;
  }
}

export async function rebasedHandoff(
  input: RebaseContext & { pull: ForgePull; recorded: boolean },
): Promise<MergeAttempt> {
  const { forge, change, pull, guard, boundary } = input;
  const head = guard?.head ?? change.headSha;
  const earlier = guard?.unresolved?.();
  // i18n-exempt: served to the crewmate in the merge answer, stays English
  if (earlier) return { ok: false, text: `Cannot merge yet: ${earlier}.`, stop: "outcome" };
  const hold = guard?.held?.();
  // i18n-exempt: served to the crewmate in the merge answer, stays English
  if (hold) return { ok: false, text: `Cannot merge yet: ${hold}.`, stop: "guidance" };
  const label = forge.label(change);
  try {
    const rebased = await (input.rebase ?? leasedRebase)({
      repoDir: input.repoDir as string,
      branch: change.branch,
      base: pull.base as string,
      expectedHead: head,
      // The approval's last look, and the attempt it records, come right before the write.
      beforeWrite: () =>
        guard?.held?.() ??
        guard?.beforeDispatch(head, input.recorded) ??
        boundary?.beforeDispatch(head, input.recorded),
    });
    // i18n-exempt: served to the crewmate in the merge answer, stays English
    const text = `Cannot merge yet: ${label} was behind the main branch, so its branch was rebased and updated only because it was still at ${head}; it is now at ${rebased.headSha}. Fetch that version, check that your checkout holds nothing the rebase left out, move your checkout onto it without pushing again, and declare the repair; the merge goes only once its checks pass and the approval covers it.`;
    return {
      ok: false,
      text,
      // i18n-exempt: served to the crewmate in the merge answer, stays English
      plain: "it was behind the main branch and has been rebased",
      stop: "moved",
      dispatched: true,
    };
  } catch (caught) {
    if (caught instanceof RebaseUncertain)
      return {
        ok: false,
        // i18n-exempt: served to the crewmate in the merge answer, stays English
        text: `Cannot merge yet: ${caught.message}`,
        problem: caught.message,
        stop: "outcome",
        noResend: true,
        dispatched: true,
      };
    if (caught instanceof RebaseRefused)
      return {
        ok: false,
        // i18n-exempt: served to the crewmate in the merge answer, stays English
        text: `Cannot merge yet: ${caught.message}. Rebase it in your working copy and push it.`,
        problem: caught.message,
        stop: "refused",
      };
    throw caught;
  }
}

/**
 * GitLab's bare 405 on the merge PUT (`ForgeBaseMoved` with `holdsApproval`
 * false, raised in `gitlab/client.ts` and shared with the retry of a merge the
 * host cannot take yet; GitHub's holds the approval and never rebases), for a
 * task's own change it reads as behind at the version merged: rebased
 * instead. Any other refusal, or a change that moved, is undefined and keeps
 * its ordinary answer.
 */
export async function rebasedAfter405(
  caught: unknown,
  input: RebaseContext,
): Promise<MergeAttempt | undefined> {
  const { forge, change } = input;
  if (!(caught instanceof ForgeBaseMoved) || caught.holdsApproval) return undefined;
  if (change.number === undefined) return undefined;
  const pull = await input.pullOf(forge, change.number).catch(() => undefined);
  if (!pull || !rebaseEligible(forge, pull, change.headSha, input.repoDir)) return undefined;
  return rebasedHandoff({ ...input, pull, recorded: true });
}
