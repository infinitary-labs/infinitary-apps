import { hasChangeRequests } from "@shared/forge";
import type { Forge, ForgeChange, ForgePull } from "../forge";
import type { MergeAttempt, readinessStop } from "./changeMerge";
import { leasedRebase, RebaseRefused, RebaseUncertain, RebaseWithheld } from "./leasedRebase";
import { NEW_MERGE_OFFER } from "./mergeIssuerWords";
import { type MergeBoundary, type MergeGuard, withdrawnOutcome } from "./mergeOutcome";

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
  guard: MergeGuard | undefined,
): boolean {
  return (
    forge.rebasesBehind === true &&
    forge.holdsRemote !== undefined &&
    // A saved approval at this version, naming the project it covers, is what
    // the write, its record and the route are bound to.
    guard?.approval !== undefined &&
    guard.place !== undefined &&
    guard.head === head &&
    // One update from a version under an approval, whatever the branch reads after it.
    guard.rebaseSent !== true &&
    repoDir !== undefined &&
    pull.state === "open" &&
    !pull.merged &&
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
 * The new version needs passing checks and either an accepted repair or a new
 * offer if the approval is bound to the old version (docs/forge.md, "A merge
 * request behind its target").
 *
 * A rebase that did not run (a conflict, a branch that moved, an origin that is
 * not the project's own) answers with `held`, the existing "behind" stop that
 * sends the crewmate to repair it by hand.
 */
export type RebaseContext = {
  forge: Forge;
  /** The merge's own last policy look (`SettleService.mergeBoundary`), run again before the write. */
  boundary: MergeBoundary | undefined;
  change: ForgeChange;
  /** The project's folder, set only for the task's own change. */
  repoDir: string | undefined;
  pullOf(forge: Forge, number: number): Promise<ForgePull>;
  guard: MergeGuard | undefined;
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
  input: RebaseContext & { pull: ForgePull; held: MergeAttempt },
): Promise<MergeAttempt> {
  const { forge, change, pull, guard, boundary } = input;
  const place = guard?.place;
  // An outcome another task left unread while the rebase was prepared waits; any other look is guidance.
  let unread = false;
  let policy: ReturnType<MergeBoundary["beforeDispatch"]>;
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
      holdsRemote: (address) => place !== undefined && forge.holdsRemote?.(address, place) === true,
      // The approval's last look, the merge's own policy look, and the unbound attempt naming the branch and
      // the version it will hold, come right before the write.
      beforeWrite: (to) => {
        const earlier = guard?.unresolved?.();
        unread = earlier !== undefined;
        const held = earlier ?? guard?.held?.();
        if (held !== undefined) return held;
        policy = boundary?.beforeDispatch(head, true);
        return (
          (typeof policy === "object" ? policy.text : policy) ??
          guard?.beforeDispatch(head, false, { branch: change.branch, to })
        );
      },
    });
    // i18n-exempt: served to the crewmate in the merge answer, stays English
    const next = guard?.offerBound
      ? NEW_MERGE_OFFER
      : "Declare the repair; the merge goes only once its checks pass and the approval covers it.";
    // i18n-exempt: served to the crewmate in the merge answer, stays English
    const text = `Cannot merge yet: ${label} was behind the main branch, so its branch was rebased and updated only because it was still at ${head}; it is now at ${rebased.headSha}. Fetch that version, check that your checkout holds nothing the rebase left out, and move your checkout onto it without pushing again. ${next}`;
    return {
      ok: false,
      text,
      // i18n-exempt: served to the crewmate in the merge answer, stays English
      plain: "it was behind the main branch and has been rebased",
      stop: "moved",
    };
  } catch (caught) {
    if (caught instanceof RebaseUncertain) {
      // The unbound attempt recorded right before the write stays: a kept approval reads the branch.
      return {
        ok: false,
        // i18n-exempt: served to the crewmate in the merge answer, stays English
        text: `Cannot merge yet: ${caught.message}`,
        problem: caught.message,
        stop: "outcome",
      };
    }
    if (caught instanceof RebaseWithheld) {
      if (typeof policy === "object") return withdrawnOutcome(policy);
      return {
        ok: false,
        // i18n-exempt: served to the crewmate in the merge answer, stays English
        text: `Cannot merge yet: ${caught.message}.`,
        stop: unread ? "outcome" : "guidance",
      };
    }
    if (caught instanceof RebaseRefused) return input.held;
    throw caught;
  }
}

/**
 * The captain's own click, which reads nothing else of the host before it
 * sends: where the app rebases a behind request and a saved approval at this
 * version covers it, the request is read once for that. A read that cannot be
 * made, or any answer but an eligible behind request, leaves the merge as it was.
 */
export async function probeRebaseHold(
  { forge, guard, change, pullOf, repoDir }: RebaseContext,
  stopFor: typeof readinessStop,
): Promise<{ pull: ForgePull; held: MergeAttempt } | undefined> {
  if (!hasChangeRequests(forge.kind) || change.number === undefined) return undefined;
  if (forge.rebasesBehind !== true || guard?.approval === undefined) return undefined;
  const pull = await pullOf(forge, guard.prNumber ?? change.number).catch(() => undefined);
  if (!pull || !rebaseEligible(forge, pull, guard.head, repoDir, guard)) return undefined;
  const held = stopFor(forge, pull, { head: guard.head });
  return held?.stop === "behind" ? { pull, held } : undefined;
}

/** The request with its source branch's own head read by name, apart from the request's snapshot of it. */
export async function withSourceHead(
  forge: Forge,
  pull: ForgePull,
  branch: string | undefined,
): Promise<ForgePull> {
  const sourceHead = branch ? await forge.branchHead?.(branch).catch(() => undefined) : undefined;
  return sourceHead ? { ...pull, sourceHead } : pull;
}
