import { COMMITS_UNDER_READ } from "@shared/work";
import { isAncestor, resolveCommit } from "./changeReading";
import { APP_GIT_EMAIL, APP_GIT_NAME, git } from "./git";

type Listed = {
  sha: string;
  parents: string[];
  /** What a rebase and a cherry-pick keep of a commit: its author, when it was written and its subject. */
  mark: string;
};

/**
 * The commit a stacked change's own lines are counted from: the default
 * branch as the change took it (`fork`), with the batch it was rebuilt on and
 * each approved version under it (`versions`) merged in. A version under the
 * head that already holds the fork is that commit itself. Otherwise the change
 * took newer commits from the default branch after it, or was rebased with
 * that work replayed, and no commit under the head holds both, so git merges
 * them into one that no branch names.
 *
 * Lines written to settle a clash between them stay in the count: the merge
 * keeps the default branch's side of a clash, and whoever made the change
 * wrote what the head holds instead.
 */
export async function stackedBase(
  repoDir: string,
  read: {
    head: string;
    /** The ref the change is measured against (`reviewDiffBase`), and where the head left it. */
    main: string;
    fork: string;
    batch?: string;
    versions: readonly string[];
  },
): Promise<string> {
  let base = read.fork;
  for (const next of [read.batch, ...(await versionsUnder(repoDir, read))])
    if (next) base = await joined(repoDir, base, next);
  return base;
}

/**
 * Which of `commits` are part of `at`; none when `at` is not here. A commit
 * that is not here reads as no part of it.
 */
export async function heldIn(
  repoDir: string,
  commits: readonly string[],
  at: string,
): Promise<Set<string>> {
  if (!commits.length || !(await resolveCommit(repoDir, at))) return new Set();
  const here = await present(repoDir, commits);
  if (!here.length) return new Set();
  const outside = new Set((await git(repoDir, ["rev-list", ...here, `^${at}`])).split("\n"));
  return new Set(here.filter((commit) => !outside.has(commit)));
}

/**
 * Those of `versions` whose work is under the head, nearest first: by their
 * own ids, or replayed by a rebase, which gives every commit a new one.
 */
async function versionsUnder(
  repoDir: string,
  { head, main, versions }: { head: string; main: string; versions: readonly string[] },
): Promise<string[]> {
  const named = [...new Set(versions)];
  if (!named.length) return [];
  const under = await listed(repoDir, [
    `--max-count=${COMMITS_UNDER_READ}`,
    `${head}^@`,
    `^${main}`,
  ]);
  const ids = placesOf(under);
  const found = under.filter(({ sha }) => named.includes(sha)).map(({ sha }) => sha);
  const others = named.filter((version) => !ids.has(version));
  if (!others.length) return found;
  // Walked together once: a project may have hundreds of approved versions, most of them in no way under this one.
  const beside = await listed(repoDir, ["--ignore-missing", ...others, `^${main}`, `^${head}`]);
  const apart = placesOf(beside);
  if (under.length === COMMITS_UNDER_READ)
    for (const version of await present(
      repoDir,
      others.filter((other) => !apart.has(other)),
    ))
      if (await isAncestor(repoDir, version, head)) found.push(version);

  const taken = new Set(reachable(under, ids, found).map(({ sha }) => sha));
  const replays = new Map<string, { sha: string; place: number }>();
  for (const [place, commit] of under.entries())
    if (commit.parents.length < 2 && !taken.has(commit.sha) && !replays.has(commit.mark))
      replays.set(commit.mark, { sha: commit.sha, place });
  if (!beside.some(({ mark }) => replays.has(mark))) return found;
  const candidates = others
    .flatMap((version) => {
      const own = reachable(beside, apart, [version]).filter(({ parents }) => parents.length < 2);
      // A rebase keeps no merge commit, so a version that ends in one was replayed up to the commit before it.
      const last = own[0] && replays.get(own[0].mark);
      return last ? [{ version, own, last }] : [];
    })
    .sort((a, b) => a.last.place - b.last.place);
  for (const { version, own, last } of candidates) {
    // Already in a nearer version: an earlier version of the same work, or a change that one was built on.
    if (taken.has(last.sha) || !(await holdsAll(repoDir, last.sha, version))) continue;
    found.push(version);
    for (const { mark } of own) {
      const replay = replays.get(mark);
      if (replay) taken.add(replay.sha);
    }
  }
  return found;
}

/** The commits `args` select, each before the ones it builds on. */
async function listed(repoDir: string, args: readonly string[]): Promise<Listed[]> {
  const said = await git(repoDir, [
    "log",
    "--topo-order",
    "--no-show-signature",
    "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%s",
    ...args,
  ]);
  return said
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", parents = "", ...mark] = line.split("\0");
      return { sha, parents: parents.split(" ").filter(Boolean), mark: mark.join("\0") };
    });
}

async function present(repoDir: string, commits: readonly string[]): Promise<string[]> {
  if (!commits.length) return [];
  return (await git(repoDir, ["rev-list", "--ignore-missing", "--no-walk", ...commits]))
    .split("\n")
    .filter(Boolean);
}

/** Each listed commit's place in the list. */
const placesOf = (commits: readonly Listed[]) =>
  new Map(commits.map(({ sha }, place) => [sha, place] as const));

/** Those of the listed commits that are one of `from` or under one, in the list's order. */
function reachable(
  commits: readonly Listed[],
  places: ReadonlyMap<string, number>,
  from: readonly string[],
): Listed[] {
  const reached = new Set<number>();
  const next = [...from];
  for (let sha = next.pop(); sha !== undefined; sha = next.pop()) {
    const place = places.get(sha);
    if (place === undefined || reached.has(place)) continue;
    reached.add(place);
    next.push(...(commits[place] as Listed).parents);
  }
  return [...reached].sort((a, b) => a - b).map((place) => commits[place] as Listed);
}

/**
 * Whether `at` holds all of `version`'s work, not only the commit they share:
 * merging the version into it changes no file, apart from the files whose
 * clash the rebase settled.
 */
async function holdsAll(repoDir: string, at: string, version: string): Promise<boolean> {
  const merged = await mergeOf(repoDir, at, version);
  if (!merged) return false;
  const changed = await git(
    repoDir,
    ["diff-tree", "-r", "-z", "--name-only", "--no-renames", at, merged.tree],
    { trim: false },
  );
  return changed
    .split("\0")
    .filter(Boolean)
    .every((path) => merged.clashing.has(path));
}

/** One commit holding both, `ours` winning a clash; `ours` alone where this git cannot settle one. */
async function joined(repoDir: string, ours: string, theirs: string): Promise<string> {
  if (await isAncestor(repoDir, theirs, ours)) return ours;
  if (await isAncestor(repoDir, ours, theirs)) return theirs;
  let merged = await mergeOf(repoDir, ours, theirs, ["-X", "ours"]);
  if (!merged) {
    // Git before 2.43 takes no strategy option here, so it joins only what does not clash.
    merged = await mergeOf(repoDir, ours, theirs);
    if (!merged || merged.clashing.size) return ours;
  }
  // i18n-exempt: the message of a commit no branch names, never shown to a person
  return git(
    repoDir,
    ["commit-tree", merged.tree, "-p", ours, "-p", theirs, "-m", "a stacked change's base"],
    { env: SAME_EVERY_TIME },
  );
}

/** The commit's id is kept with the count, so one reading must name it as the last did, on any computer. */
const SAME_EVERY_TIME = {
  GIT_AUTHOR_NAME: APP_GIT_NAME,
  GIT_AUTHOR_EMAIL: APP_GIT_EMAIL,
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: APP_GIT_NAME,
  GIT_COMMITTER_EMAIL: APP_GIT_EMAIL,
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

/** Git's merge of two commits, written to no branch; undefined where this git takes no such merge. */
async function mergeOf(
  repoDir: string,
  ours: string,
  theirs: string,
  options: readonly string[] = [],
): Promise<{ tree: string; clashing: Set<string> } | undefined> {
  let said: string;
  try {
    said = await git(
      repoDir,
      [
        "merge-tree",
        "--write-tree",
        "--allow-unrelated-histories",
        "--no-messages",
        "--name-only",
        "-z",
        ...options,
        ours,
        theirs,
      ],
      { trim: false },
    );
  } catch (caught) {
    const { code, stdout } = caught as { code?: unknown; stdout?: unknown };
    if (code === 129) return undefined;
    if (code !== 1) throw caught;
    said = String(stdout ?? "");
  }
  const [tree = "", ...clashing] = said.split("\0").filter(Boolean);
  return tree ? { tree, clashing: new Set(clashing) } : undefined;
}
