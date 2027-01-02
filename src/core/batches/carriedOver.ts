import type { BatchChange } from "@shared/batches";
import { goesBehind } from "./lineBehind";
import {
  carriedTrees,
  editedWhereMoved,
  recommitted,
  shortVersions,
  unreadableAmong,
} from "./recommitted";
import type { TipMember } from "./tip";

/** A change at one version, as a mark names it. */
type Version = NonNullable<BatchChange["onBatch"]>["members"][number];

/** What leaves a tip whose changes are carried over, and what its going means for the others. */
export type Leaving = {
  /** The places of the changes that leave. */
  places?: ReadonlySet<number>;
  /** The changes that went with the version beneath them. */
  gone?: readonly Version[];
  /** Whether that version of a change merged, or stands in the open batch: then nobody loses it. */
  landed?: (version: Version) => boolean;
  /** A change's mark as the line has it now, beside the one it joined with. */
  mark?: (taskId: string) => BatchChange["onBatch"];
};

/** Where a version's own work starts, for one read as a difference from there; else git finds it. */
const startOf = ({ member }: TipMember): string | undefined =>
  member.onBatch?.head ??
  member.heldBase ??
  (member.appliedParent === undefined ? undefined : member.admission?.base);

/**
 * `members`, which stand on `from` one on the other, written again on `onto` with none tried
 * again and each that stays in one git process. One that leaves takes along only those whose own
 * record names it: one built on it, stacked on its branch, or rebuilt on a batch version that
 * carried it. One that clashes there, adds nothing any more or would lose a part comes off the
 * same way, alone, for its own try to read. What leaves is in no commit written here.
 */
export async function carriedOver(input: {
  repoDir: string;
  from: string;
  onto: string;
  members: readonly TipMember[];
  at: number;
  /** The ref that keeps the last commit written. */
  keep: string;
  leaving?: Leaving;
}): Promise<TipMember[]> {
  const { repoDir, members } = input;
  const { places, gone = [], landed = () => false, mark } = input.leaving ?? {};
  const line = members.map(({ member }) => member);
  const off = new Map(gone.filter((one) => !landed(one)).map(({ taskId, head }) => [taskId, head]));
  const leaves = new Set(places);
  const goes = (place: number) => {
    if (leaves.has(place)) return true;
    const { member } = members[place] as TipMember;
    const parent = goesBehind(member, line);
    return (
      (parent !== undefined && off.has(parent)) ||
      [member.onBatch, mark?.(member.taskId)].some((on) =>
        on?.members.some(
          ({ taskId, head }) => taskId !== member.taskId && off.get(taskId) === head,
        ),
      )
    );
  };
  const kept: TipMember[] = [];
  let [from, onto] = [input.from, input.onto];
  for (let place = 0; place < members.length; ) {
    if (goes(place)) {
      const { member } = members[place] as TipMember;
      if (!landed(member)) off.set(member.taskId, member.head);
      from = member.commit;
      place += 1;
      continue;
    }
    let end = place + 1;
    while (end < members.length && !goes(end)) end += 1;
    const going = members.slice(place, end);
    if (from === onto) {
      kept.push(...going);
      from = onto = (going.at(-1) as TipMember).member.commit;
      place = end;
      continue;
    }
    const trees = await carriedTrees(
      repoDir,
      from,
      onto,
      going.map(({ member }) => member.commit),
    );
    // A git that cannot answer leaves the rest to their own tries.
    if (!trees) return kept;
    const written = trees.length
      ? await recommitted({
          repoDir,
          onto,
          members: going.slice(0, trees.length).map(({ member }) => member),
          trees,
          at: input.at,
          keep: input.keep,
        })
      : [];
    const on = written.map((member, index) => ({ key: (going[index] as TipMember).key, member }));
    const short = await lostPart(repoDir, { from, onto, trees }, on);
    for (const index of short) leaves.add(place + index);
    const whole = short[0] ?? on.length;
    if (!short.length && whole < going.length) leaves.add(place + whole);
    kept.push(...on.slice(0, whole));
    if (whole > 0) {
      from = (going[whole - 1] as TipMember).member.commit;
      onto = (on[whole - 1] as TipMember).member.commit;
    }
    place += whole;
  }
  return kept;
}

/**
 * The places among `written` of each change whose version may have lost a part on the way from
 * `from` to `onto`. Two changes that made one same edit combined it once, in the first one's
 * commit, so carrying the second away from the first loses that edit without a clash. Only one
 * that edited a file the move changed can, and merging it in again tells.
 */
async function lostPart(
  repoDir: string,
  { from, onto, trees }: { from: string; onto: string; trees: readonly string[] },
  written: readonly TipMember[],
): Promise<number[]> {
  if (!written.length) return [];
  /** The change's own earlier versions in the one it is built on, which its difference leaves out. */
  const earlier = ({ member }: TipMember) =>
    (member.onBatch?.members ?? []).flatMap(({ taskId, head }) =>
      taskId === member.taskId ? [head] : [],
    );
  const starts = written.flatMap((on) => startOf(on) ?? []);
  const unread = starts.length
    ? await unreadableAmong(repoDir, [...starts, ...written.flatMap(earlier)])
    : new Set<string>();
  const read = (on: TipMember) =>
    ![startOf(on), ...earlier(on)].some((head) => head !== undefined && unread.has(head));
  const edited = await editedWhereMoved(
    repoDir,
    from,
    onto,
    [
      ...new Set(
        written
          .filter((on) => on.member.fork === undefined && read(on))
          .flatMap((on) => (startOf(on) ? earlier(on) : [on.member.head])),
      ),
    ],
    {
      starts: Object.fromEntries(
        written.filter(read).flatMap((on) => {
          const start = startOf(on);
          return start ? [[on.member.head, start]] : [];
        }),
      ),
      besides: Object.fromEntries(
        written.flatMap(({ member }) =>
          member.generatedKept ? [[member.head, member.generatedKept]] : [],
        ),
      ),
    },
  );
  const short = new Set<number>();
  const checked: { index: number; merge: string; tree: string }[] = [];
  for (const [index, on] of written.entries()) {
    const { fork, head, commit, generatedKept } = on.member;
    const tree = trees[index] as string;
    // A reviewed pull request goes in whole, so it is merged again and must read the same.
    if (fork !== undefined)
      checked.push({ index, merge: `${written[index - 1]?.member.commit ?? onto} ${head}`, tree });
    else if (!read(on) || earlier(on).some((own) => edited.has(own))) short.add(index);
    else if (!edited.has(head)) continue;
    // Merged in again, it would clash in the generated files whose copy the batch kept.
    else if (generatedKept) short.add(index);
    else {
      const start = startOf(on);
      checked.push({ index, merge: `${start ? `${start} -- ` : ""}${commit} ${head}`, tree });
    }
  }
  for (const at of await shortVersions(repoDir, checked))
    short.add((checked[at] as { index: number }).index);
  return [...short].sort((a, b) => a - b);
}
