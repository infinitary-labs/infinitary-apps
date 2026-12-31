import type { BatchChange } from "@shared/batches";
import type { OwnWork } from "@shared/ownWork";
import { heldIn, readableCommits } from "../workspace/ancestry";
import { generatedPaths, git, NO_LAZY_FETCH } from "../workspace/git";
import { type ApprovedVersion, commitOf, type Joined, stackedBase } from "../workspace/stackedBase";
import type { BatchBranchVersion } from "./branchVersions";
import { type DroppedWork, droppedWork } from "./droppedWork";
import { rebased, settledTree } from "./stackReplay";

type Carried = BatchBranchVersion["members"][number];

/** What a change's version is read against to tell its own work (`ownWorkOf`). */
export type OwnWorkFacts = {
  repoDir: string;
  taskId: string;
  head: string;
  /** The branch work goes into, as it was last fetched. */
  main: string;
  /** The batch and practice versions the record can name (`recordedVersions`). */
  versions: readonly BatchBranchVersion[];
  /** A batch version already known to be the one it is built on: a saved mark, or a fix's held version. */
  on?: BatchBranchVersion;
  /** The version of the task it was built on that its branch holds. */
  parent?: Carried;
  /** `parent` was replaced by a newer version it replays onto, so its own work always starts there. */
  replaced?: boolean;
  /** Every version of the task it was built on that the record names. */
  parentVersions?: readonly string[];
  /** The stacked branch's version it was verified against. */
  stackedOn?: string;
  /** Other tasks' versions a merge approval covers, which go in by themselves. */
  approved?: readonly (ApprovedVersion & { taskId: string })[];
  /** Whether a change stands at that version: ahead in the batch, waiting for one, or merged at it. */
  stands: (carried: Carried) => boolean;
  /** As `CombineInput.regenerates`. */
  regenerates?: boolean;
};

/**
 * Why a version's own work cannot be told from what it was built on: it holds work of a change that
 * left a batch (`departed`), a version whose changes the record cannot say (`unknown`), an earlier
 * version of its own that cannot be taken out of a batch version (`earlier`), or work the change it
 * was built on dropped (`dropped`). `version` is the one to rebuild it without.
 */
export type Untold =
  | { why: "departed" | "unknown" | "earlier"; version: string }
  | ({ why: "dropped" } & DroppedWork);

/** A change's own work; with `untold`, only as near as a line count comes, and never to go in. */
export type OwnWorkRead = { work: OwnWork; untold?: Untold };

/**
 * The one reading of a change's own work (docs/forge.md, "A change's own work"): the commit its
 * version is built on, the changes under it, and its own work as one commit on that base. The base
 * joins the branch work goes into, as the version took it, with every other change's version under
 * it, so a change that leaves a batch later takes nothing of this one with it and leaves nothing
 * behind. Every commit it writes is the same each time it is worked out.
 */
export async function ownWorkOf(facts: OwnWorkFacts): Promise<OwnWorkRead> {
  const { repoDir, taskId, head, main, parent, stackedOn } = facts;
  const { on, own, start } = await startOf(facts);
  const from = start ?? { head: main, members: [] };
  const beyond = await versionsBeyond(facts, start?.head);
  const departed = await departedFrom(facts, beyond, from.members);
  let untold: Untold | undefined = departed && {
    why: departed.members.length ? "departed" : "unknown",
    version: departed.head,
  };

  // The batch version it was built on may be beside its parent's and carry none of that parent.
  const beside =
    parent && start && (await besideStart(facts, parent, from, beyond))
      ? !(await holdsCommit(repoDir, start.head, parent.head))
      : false;
  const under = [
    ...(start ? [start] : []),
    ...(parent && beside ? [{ head: parent.head, members: [parent] }] : []),
    ...beyond.filter((version) => foreign(facts, version)),
  ];
  // What it starts from is read as holding what the batch version under it carried of its own.
  const holding = on ?? own;
  const parts: { head: string; without: string; landed?: boolean }[] = [];
  const earlier: NonNullable<OwnWork["earlier"]> = [];
  const kept = new Set<string>();
  for (const version of under) {
    const batch = version === start ? holding : beyond.includes(version) ? version : undefined;
    const taken = batch && !batch.landed ? await withoutOwn(facts, batch, version.head) : undefined;
    if (taken === null)
      untold ??= {
        why: batch?.members.length ? "earlier" : "unknown",
        version: batch?.head ?? version.head,
      };
    for (const each of taken?.earlier ?? [])
      if (!earlier.some(({ head: at }) => at === each.head)) earlier.push(each);
    for (const path of taken?.kept ?? []) kept.add(path);
    parts.push({
      head: version.head,
      without: taken?.without ?? version.head,
      ...(batch?.landed ? { landed: true } : {}),
    });
  }
  if (stackedOn) {
    const held = await git(repoDir, ["merge-base", stackedOn, head], { env: NO_LAZY_FETCH });
    parts.push({ head: held, without: held });
  }

  const fork = await git(repoDir, ["merge-base", main, head], { env: NO_LAZY_FETCH });
  const approved = facts.approved ?? [];
  const join = (on: { head: string; landed?: boolean }[], before?: Joined) =>
    stackedBase(repoDir, { head, main, fork, on, versions: approved }, before);
  const whole = await join(parts);
  const without = earlier.length
    ? await join(
        parts.map(({ without: at, landed }) => ({ head: at, ...(landed ? { landed } : {}) })),
        whole,
      )
    : whole;

  const besideParent = async () => {
    // One that merged whole may name no change any more.
    const carrying = under.filter(
      ({ head: at, landed, members }) =>
        at !== parent?.head &&
        ((landed && !members.length) ||
          members.some(
            ({ taskId: id, head: was }) => id === parent?.taskId && was !== parent.head,
          )),
    );
    return Promise.all(
      carrying.map(async ({ head: at }) => ({
        head: at,
        fork: await git(repoDir, ["merge-base", main, at], { env: NO_LAZY_FETCH }),
      })),
    );
  };
  const dropped =
    !untold && facts.parentVersions?.length
      ? await droppedWork({
          batches: await besideParent(),
          repoDir,
          head,
          versions: facts.parentVersions,
          without: [main, stackedOn, parent?.head],
          before: whole.base,
          after: head,
        })
      : undefined;
  if (dropped) untold = { why: "dropped", ...dropped };

  const ownOn = (base: string) => commitOf(repoDir, `${head}^{tree}`, [base]);
  const commit = await ownOn(without.base);
  // A batch's own member says far more, its own recorded work included, which this record leaves out.
  const names = (carried: readonly Carried[]) =>
    carried.map(({ taskId: id, head: at }) => ({ taskId: id, head: at }));
  const others = (carried: readonly Carried[]) => {
    const each = names(carried).filter((member) => member.taskId !== taskId);
    return [...new Map(each.map((member) => [keyOf(member), member])).values()];
  };
  const known = others([...(parent ? [parent] : []), ...under.flatMap(({ members }) => members)]);
  const said = named(known);
  const alone = others(approved.filter(({ head: at }) => whole.found.includes(at))).filter(
    (member) => !said.has(keyOf(member)),
  );
  return {
    work: {
      head,
      base: whole.base,
      commit,
      ...(without.marked !== without.base ? { carried: await ownOn(without.marked) } : {}),
      ...(on ? { on: { head: on.head, members: names(on.members) } } : {}),
      under: [...known, ...alone],
      ...(alone.length ? { approved: alone } : {}),
      ...(earlier.length ? { earlier } : {}),
      ...(kept.size ? { kept: [...kept].sort() } : {}),
    },
    ...(untold ? { untold } : {}),
  };
}

/**
 * Whether the parent's own branch says more than `from`, the batch version the change starts from:
 * that version does not carry it, or its branch holds one of `beyond`, whose work the parent may
 * have dropped since. Joined without the parent, that work would read as dropped by this change.
 */
async function besideStart(
  facts: OwnWorkFacts,
  parent: Carried,
  from: Pick<BatchBranchVersion, "members">,
  beyond: readonly BatchBranchVersion[],
): Promise<boolean> {
  const { repoDir, head } = facts;
  if (!named(from.members).has(keyOf(parent))) return true;
  const others = beyond.filter((version) => foreign(facts, version));
  if (!others.length || !(await holdsCommit(repoDir, head, parent.head))) return false;
  const held = await Promise.all(
    others.map((version) => holdsCommit(repoDir, parent.head, version.head)),
  );
  return held.includes(true);
}

const keyOf = ({ taskId, head }: Carried): string => `${taskId} ${head}`;
const named = (carried: readonly Carried[]) => new Set(carried.map(keyOf));

/** Whether a version holds work that is not this change's alone, or that nobody can name. */
const foreign = (
  { taskId }: Pick<OwnWorkFacts, "taskId">,
  { landed, members }: BatchBranchVersion,
): boolean => landed || members.length === 0 || members.some((member) => member.taskId !== taskId);

/**
 * Where a version starts. `on`: the batch version it is built on, the known one or the nearest its
 * branch holds that carried another change, or whose changes the record cannot say, or whose every
 * change merged. Without one, the version of the task it was built on, and `own` is then the batch
 * version under that one which carried an earlier version of this change. A parent since replaced
 * is always the start: only a difference read from it leaves that version's work out.
 */
async function startOf(facts: OwnWorkFacts): Promise<{
  start?: BatchBranchVersion;
  on?: BatchBranchVersion;
  own?: BatchBranchVersion;
}> {
  const { repoDir, taskId, parent, replaced } = facts;
  if (facts.on) {
    const { on } = facts;
    // Built on a batch version and then on its parent's, which holds that one: only its difference
    // from the parent is its own.
    const holds =
      parent && parent.head !== on.head && (await holdsCommit(repoDir, parent.head, on.head));
    return { on, start: holds ? { ...on, head: parent.head } : on };
  }
  const beyond = await versionsBeyond(facts, parent?.head);
  const on = replaced ? undefined : beyond.find((version) => foreign(facts, version));
  if (on) return { on, start: on };
  if (!parent) return {};
  const own = (await versionsBeyond(facts)).find(
    (version) =>
      !beyond.includes(version) && version.members.some((member) => member.taskId === taskId),
  );
  return { start: { head: parent.head, members: [parent] }, ...(own ? { own } : {}) };
}

async function holdsCommit(repoDir: string, head: string, ancestor: string): Promise<boolean> {
  return git(repoDir, ["merge-base", "--is-ancestor", ancestor, head], { env: NO_LAZY_FETCH }).then(
    () => true,
    (caught: unknown) => {
      if ((caught as { code?: unknown }).code !== 1) throw caught;
      return false;
    },
  );
}

/**
 * The recorded versions the branch holds and neither the branch work goes into, the stacked branch
 * nor `start` does, nearest first. One whose changes the record cannot say is left out where
 * another such version holds it that says its own or landed whole: a version carries what every
 * version under it carried.
 */
async function versionsBeyond(
  { repoDir, head, versions, main, stackedOn }: OwnWorkFacts,
  start?: string,
): Promise<BatchBranchVersion[]> {
  if (versions.length === 0) return [];
  const named = new Map(versions.map((version) => [version.head, version]));
  // Every descendant comes before what it holds, so the first match holds the others on its line.
  const past = async (...held: string[]) =>
    (
      await git(
        repoDir,
        [
          "rev-list",
          "--topo-order",
          head,
          ...[main, stackedOn, start, ...held].flatMap((version) =>
            version ? [`^${version}`] : [],
          ),
        ],
        { env: NO_LAZY_FETCH },
      )
    ).split("\n");
  const under = (await past()).flatMap((commit) => named.get(commit) ?? []);
  const says = (version: BatchBranchVersion) => version.landed || version.members.length > 0;
  const said = under.filter(says);
  if (!said.length || said.length === under.length) return under;
  const beyondSaid = new Set(await past(...said.map((version) => version.head)));
  return under.filter((version) => says(version) || beyondSaid.has(version.head));
}

/**
 * The one of `beyond`, the versions the branch holds past its start, whose work it would bring
 * back, as where a crewmate merged one batch version into a branch built on another: it carried
 * another change which neither stands nor is among `members`, those the start holds, at that
 * version, or the record cannot say its changes. An earlier version of the task the change was
 * built on is no such change on a version its parent was built on: the parent was approved with it.
 */
async function departedFrom(
  facts: OwnWorkFacts,
  beyond: readonly BatchBranchVersion[],
  members: readonly Carried[],
): Promise<BatchBranchVersion | undefined> {
  const { taskId, parent } = facts;
  const at = named(members);
  const besideParent = parent && beyond.length ? await versionsBeyond(facts, parent.head) : [];
  return beyond.find(
    (version) =>
      !version.landed &&
      (version.members.length === 0 ||
        version.members.some(
          (carried) =>
            carried.taskId !== taskId &&
            (carried.taskId !== parent?.taskId ||
              besideParent.some(({ head }) => head === version.head)) &&
            !facts.stands(carried) &&
            !at.has(keyOf(carried)),
        )),
  );
}

/**
 * `from`, a commit that holds the batch version `version`, without the change's own earlier
 * versions that one carried and that do not stand: each is taken out newest first, as a revert of
 * the version's own commit of it. Null when nothing says how: that commit cannot be told among the
 * version's, a later change of the version changed the same lines, or the version holds a commit
 * its `members` do not name.
 */
async function withoutOwn(
  facts: OwnWorkFacts,
  version: BatchBranchVersion,
  from: string,
): Promise<{ without: string; earlier: NonNullable<OwnWork["earlier"]>; kept: string[] } | null> {
  const { repoDir, taskId } = facts;
  const plain = { without: from, earlier: [], kept: [] };
  const places = version.members.flatMap((member, place) =>
    member.taskId === taskId && !facts.stands(member) ? [place] : [],
  );
  const listed = await git(
    repoDir,
    ["rev-list", "--first-parent", "--reverse", version.head, `^${facts.main}`],
    { env: NO_LAZY_FETCH },
  );
  const commits = listed.split("\n").filter(Boolean);
  // The default branch holds the whole version, so the change's earlier work is under it already.
  if (commits.length === 0) return plain;
  // It may hold only the version's first changes, where a batch it was made on merged since.
  if (places.length === 0 && commits.length <= version.members.length) return plain;
  const found = await commitsAt(repoDir, commits, version.members.length, places);
  if (!found) return null;
  let without = from;
  const kept = new Set<string>();
  for (const commit of [...found].reverse()) {
    const reverted = await settledTree(
      repoDir,
      await rebased(repoDir, without, commit),
      await rebased(repoDir, `${commit}^`, commit),
      facts.regenerates,
    );
    if (reverted === null) return null;
    for (const path of reverted.kept) kept.add(path);
    without = await commitOf(repoDir, reverted.tree, [from]);
  }
  return {
    without,
    earlier: places.map((place, index) => ({
      head: (version.members[place] as Carried).head,
      commit: found[index] as string,
    })),
    kept: [...kept],
  };
}

/**
 * The commits at `places` of a batch version's changes, `count` of them, one commit each. The
 * project's checks may have added one commit of generated files (`generatedOnTop`, `./combine`),
 * on top or under a practice's own changes; undefined when which commit that is would change the
 * answer, or when the version's commits are not its changes'. With no place to find, the newest
 * such commit answers: every rebuilt change of a batch asks, and each commit read costs several
 * git processes.
 */
async function commitsAt(
  repoDir: string,
  commits: readonly string[],
  count: number,
  places: readonly number[],
): Promise<string[] | undefined> {
  const at = (changes: readonly string[]) => places.map((place) => changes[place] as string);
  if (commits.length === count) return at(commits);
  if (commits.length !== count + 1) return undefined;
  const answers = new Map<string, string[]>();
  for (const [place, commit] of [...commits.entries()].reverse()) {
    if (!(await generatedOnly(repoDir, commit))) continue;
    const answer = at(commits.filter((_, index) => index !== place));
    answers.set(answer.join(), answer);
    if (places.length === 0) break;
  }
  return answers.size === 1 ? [...answers.values()][0] : undefined;
}

/** Whether every file `commit` changes is one its parent marks generated. */
async function generatedOnly(repoDir: string, commit: string): Promise<boolean> {
  const parent = `${commit}^`;
  const listed = await git(
    repoDir,
    ["diff-tree", "-r", "--no-commit-id", "--name-only", "-z", parent, commit],
    { trim: false },
  );
  const files = listed.split("\0").filter(Boolean);
  if (files.length === 0) return false;
  const generated = await generatedPaths(repoDir, parent, files);
  return files.every((file) => generated.has(file));
}

/** The work of others that `change`'s offer left to their own approvals, for a new reading of it. */
export const leftAt = ({ head, work }: Pick<BatchChange, "head" | "work">) =>
  work?.head === head && work.approved ? { approved: work.approved } : {};

/**
 * The version of another task that `work` left to that task's own approval and that does not go in
 * with it: no version of that task's change under it stands, and no version that does holds it. An
 * older one counts as gone in with a newer one the branch holds too, and one under the change this
 * was built on with that change, as after a verified replay of it. So does one that the version of
 * its task that merged last holds.
 */
export async function leftToApproval(
  repoDir: string,
  work: OwnWork,
  parent: Carried | undefined,
  stands: (carried: Carried) => boolean,
  mergedWith?: (taskId: string) => string | undefined,
): Promise<Carried | undefined> {
  const goesIn = [...(parent ? [parent] : []), ...work.under.filter(stands)];
  const tasks = new Set(goesIn.map(({ taskId }) => taskId));
  const left = (work.approved ?? []).filter(({ taskId }) => !tasks.has(taskId));
  if (!left.length) return undefined;
  const heads = left.map(({ head }) => head);
  const merged = left.flatMap(({ taskId }) => mergedWith?.(taskId) ?? []);
  const over = [...goesIn.map(({ head }) => head), ...(await readableCommits(repoDir, merged))];
  const held = await Promise.all(over.map((head) => heldIn(repoDir, heads, head)));
  return left.find(({ head }) => !held.some((under) => under.has(head)));
}

/**
 * The commit whose difference from its parent a batch carries for `work`: its own work, less any
 * line that only settles a clash between two parts of its base.
 */
export const carriedCommit = (work: OwnWork): string => work.carried ?? work.commit;

/** The own work a combine read for a change, or the whole of one that goes in so, as a reviewed pull request does. */
export async function workOrWhole(
  repoDir: string,
  main: string,
  { head, work }: Pick<BatchChange, "head" | "work">,
): Promise<OwnWork> {
  if (work) return work;
  const base = await git(repoDir, ["merge-base", main, head], { env: NO_LAZY_FETCH });
  return { head, base, commit: await commitOf(repoDir, `${head}^{tree}`, [base]), under: [] };
}

/** The tree of `ours` with the own work `commit` adds on top, or null where the two clash. */
export async function withOwnWork(
  repoDir: string,
  ours: string,
  commit: string,
  regenerates: boolean | undefined,
) {
  return settledTree(repoDir, await rebased(repoDir, ours, `${commit}^`), commit, regenerates);
}
