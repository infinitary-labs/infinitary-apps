import {
  type Forge,
  type ForgeChange,
  ForgeMergeRefusal,
  type ForgePull,
  ForgeWriteError,
} from "../forge";
import type { MergeAttempt } from "./changeMerge";
import type { MergeBoundary, MergeGuard } from "./mergeOutcome";

/**
 * Rebase a task's own change on the host and hand the new version to the
 * crewmate. The approval and the checks cover the old version, so nothing
 * merges the new one until the crewmate has fetched it, checked it and
 * declared the repair, and its checks pass (docs/forge.md, "A merge request
 * behind its target").
 */
export async function rebasedHandoff(
  forge: Forge,
  change: ForgeChange,
  guard: MergeGuard | undefined,
  boundary: MergeBoundary | undefined,
): Promise<MergeAttempt> {
  const head = guard?.head ?? change.headSha;
  // `mark` true: the last look of the approval, with nothing recorded, since no merge goes out.
  const refused = guard?.beforeDispatch(head, true) ?? boundary?.beforeDispatch(head, true);
  // i18n-exempt: served to the crewmate in the merge answer, stays English
  if (refused) return { ok: false, text: `Cannot merge yet: ${refused}.`, stop: "guidance" };
  const rebased = await forge.bringUpToDate?.(change, head).catch((caught: unknown) => {
    if (!(caught instanceof ForgeWriteError) || caught.outcome !== "uncertain") throw caught;
    return caught;
  });
  if (rebased instanceof ForgeWriteError)
    // The rebase may have run: later attempts only read the branch, never send it again.
    return {
      ok: false,
      // i18n-exempt: served to the crewmate in the merge answer, stays English
      text: `Cannot merge yet: ${rebased.message}`,
      problem: rebased.message,
      noResend: true,
      stop: "outcome",
    };
  // i18n-exempt: served to the crewmate in the merge answer, stays English
  if (!rebased) return { ok: false, text: "Cannot merge: the host cannot rebase it." };
  // i18n-exempt: served to the crewmate in the merge answer, stays English
  const place = forge.place ?? "the host";
  // i18n-exempt: served to the crewmate in the merge answer, stays English
  const text = `Cannot merge yet: ${forge.label(change)} was behind the main branch, so ${place} rebased its branch; it is now at ${rebased.headSha}. Fetch that version, check that your checkout holds nothing the host's rebase left out, move your checkout onto it without pushing again, and declare the repair; the merge goes only once its checks pass and the approval covers it.`;
  return {
    ok: false,
    text,
    // i18n-exempt: served to the crewmate in the merge answer, stays English
    plain: "it was behind the main branch and has been rebased on the host",
    stop: "moved",
  };
}

/**
 * The host's own HTTP 405 on a merge of a task's own change that it reads as
 * behind, at the version merged: rebased instead. Any other refusal, or a
 * change that moved, is undefined and keeps its ordinary answer.
 */
export async function rebasedAfter405(
  caught: unknown,
  forge: Forge,
  change: ForgeChange,
  context: { pullOf(forge: Forge, number: number): Promise<ForgePull> },
  guard: MergeGuard | undefined,
  boundary: MergeBoundary | undefined,
): Promise<MergeAttempt | undefined> {
  if (!(caught instanceof ForgeMergeRefusal) || caught.status !== 405 || !forge.bringUpToDate)
    return undefined;
  if (change.number === undefined) return undefined;
  const pull = await context.pullOf(forge, change.number).catch(() => undefined);
  if (pull?.readiness !== "behind" || pull.headSha !== change.headSha) return undefined;
  return rebasedHandoff(forge, change, guard, boundary);
}
