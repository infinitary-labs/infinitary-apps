import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { COMMITS_UNDER_READ } from "@shared/work";
import { heldIn, readableCommits } from "./ancestry";
import { isAncestor } from "./changeReading";
import { APP_GIT_EMAIL, APP_GIT_NAME, git, NO_LAZY_FETCH } from "./git";

/** A version a merge approval covers, and the commit its merge put on the branch it went into, once it merged. */
export type ApprovedVersion = { head: string; landed?: string | undefined };

type Listed = {
  sha: string;
  parents: string[];
  /** What a rebase and a cherry-pick keep of a commit: its author, when it was written and its subject. */
  mark: string;
};

/** One commit that holds everything a change is built on, and the versions found under it. */
export type Joined = {
  base: string;
  /**
   * The same, with git's clash markers left where two of its parts clash. A difference read from
   * here clashes there again unless both sides agree, so work the change's author took from either
   * part while settling the clash never goes in as the change's own. It is `base` where none clash.
   */
  marked: string;
  /** Those of `versions` under the head, by their own ids or replayed. */
  found: string[];
  /** Those of `versions` whose merge the change took in. */
  landed: string[];
};

/**
 * The commit a change's own work starts from: the default branch as the change
 * took it (`fork`), with each version it was built on (`on`) and each approved
 * version under it (`versions`) merged in. A version under the head that
 * already holds the fork is that commit itself. Otherwise the change took
 * newer commits from the default branch after it, or was rebased with that
 * work replayed, and no commit under the head holds both, so git merges them
 * into one that no branch names.
 *
 * Lines written to settle a clash between them are the change's own: `base`
 * keeps the default branch's side of clashing lines, and whoever made the
 * change wrote what the head holds instead (`settled` has the clashing files).
 *
 * A version whose merge the change took in is on the default branch as the
 * change has it, where later commits may have moved or removed it, so it is
 * not merged in a second time, by itself or under a version built on it.
 * One of `on` the fork held whole once (`heldOnce`) is not either, and what
 * the head still has of it, or no longer has, is none of the change's own
 * (`asHeadHas`).
 */
export async function stackedBase(
  repoDir: string,
  read: {
    head: string;
    /** The ref the change is measured against (`reviewDiffBase`), and where the head left it. */
    main: string;
    fork: string;
    /** `landed` when the default branch holds all of its work as commits of its own. */
    on?: readonly { head: string; landed?: boolean }[];
    versions?: readonly ApprovedVersion[];
  },
  /** What the same head, `main` and `versions` joined to with another `on`: its `found` is read once. */
  before?: Joined,
): Promise<Joined> {
  const { head, main, fork, on = [], versions = [] } = read;
  let at = { base: fork, marked: fork };
  const onFork: string[] = [];
  /** Those that hold the fork: one joined to the fork alone is that commit itself. */
  const pastFork = new Set<string>();
  for (const version of on) {
    const shared = await git(repoDir, ["merge-base", version.head, fork], {
      env: NO_LAZY_FETCH,
    }).catch(noneShared);
    if (shared === fork && version.head !== fork) pastFork.add(version.head);
    else if (await heldOnce(repoDir, version.head, { fork, shared })) onFork.push(version.head);
  }
  for (const version of on)
    if (at.base === fork && at.marked === fork && pastFork.has(version.head))
      at = { base: version.head, marked: version.head };
    else if (!onFork.includes(version.head))
      at = await joined(repoDir, at, version.head, {
        head,
        landed: onFork,
        settles: !!version.landed,
      });
  const landings = versions.flatMap(({ landed }) => landed ?? []);
  const took = await heldIn(repoDir, [...new Set(landings)], at.base);
  const landed = versions.flatMap((each) =>
    each.landed && took.has(each.landed) ? [each.head] : [],
  );
  const found =
    before && before.landed.join() === landed.join()
      ? before.found
      : await versionsUnder(repoDir, { head, main, versions }, landed);
  for (const next of found)
    if (!landed.includes(next))
      at = await joined(repoDir, at, next, {
        head,
        landed: [...landed, ...onFork],
        settles: false,
      });
  for (const version of onFork) at = await asHeadHas(repoDir, at, version, { head, fork });
  return { ...(await naming(repoDir, at, onFork)), found, landed };
}

/** `at`, holding the commits of each of `versions` too, so none of them is listed as the head's own. */
async function naming(
  repoDir: string,
  at: Pick<Joined, "base" | "marked">,
  versions: readonly string[],
): Promise<Pick<Joined, "base" | "marked">> {
  const held = await heldIn(repoDir, versions, at.base);
  const others = versions.filter((version) => !held.has(version));
  if (!others.length) return at;
  const over = (commit: string) => commitOf(repoDir, `${commit}^{tree}`, [commit, ...others]);
  const base = await over(at.base);
  return { base, marked: at.marked === at.base ? base : await over(at.marked) };
}

/** How many commits that touched a version's files are asked whether they held it whole. */
const LANDINGS_READ = 50;

/**
 * Whether the default branch, up to `fork`, held all of `version`'s work at some commit: it landed
 * there, whatever was done to it since. Read from git, since a squash names none of its commits.
 * `shared` is where the two part.
 */
async function heldOnce(
  repoDir: string,
  version: string,
  { fork, shared }: { fork: string; shared: string | undefined },
): Promise<boolean> {
  if (shared === version) return true;
  if (!shared) return false;
  const files = await changedPaths(repoDir, shared, version);
  if (!files.length) return false;
  const touching = await git(repoDir, ["rev-list", "--first-parent", "--reverse", "--stdin"], {
    env: { GIT_LITERAL_PATHSPECS: "1" },
    input: [fork, `^${shared}`, "--", ...files, ""].join("\n"),
  });
  for (const commit of touching.split("\n").filter(Boolean).slice(0, LANDINGS_READ)) {
    const merged = await mergeOf(repoDir, commit, version);
    if (!merged || merged.clashing.size) continue;
    if (merged.tree === (await git(repoDir, ["rev-parse", `${commit}^{tree}`]))) return true;
  }
  return false;
}

/** Git exits 1, with no words, where two commits share no history. */
const noneShared = (caught: unknown): undefined => {
  if ((caught as { code?: unknown }).code === 1) return undefined;
  throw caught;
};

async function changedPaths(repoDir: string, from: string, to: string): Promise<string[]> {
  const listed = await git(
    repoDir,
    ["diff-tree", "-r", "-z", "--name-only", "--no-renames", from, to],
    { trim: false },
  );
  return listed.split("\0").filter(Boolean);
}

/**
 * `at`, with each file `version`'s landed work reaches read as `head` has it. The default branch
 * may have edited or dropped that work since, and a merge of the version into the change's branch
 * may have brought it back or not. So each such file is taken as it is in `at`, or with the
 * version merged in again, its lines winning a clash or losing it: whichever is nearest to the
 * head's, since none of what sets them apart is the change's own.
 */
async function asHeadHas(
  repoDir: string,
  at: Pick<Joined, "base" | "marked">,
  version: string,
  { head, fork }: { head: string; fork: string },
): Promise<Pick<Joined, "base" | "marked">> {
  const shared = await git(repoDir, ["merge-base", version, fork], { env: NO_LAZY_FETCH });
  if (shared === version) return at;
  const ours = await commitOf(repoDir, `${at.base}^{tree}`, [shared]);
  const trees = [`${at.base}^{tree}`];
  for (const side of ["ours", "theirs"]) {
    const again = await mergeOf(repoDir, ours, version, ["-X", side]);
    if (again) trees.push(again.tree);
  }
  const lists = await Promise.all(
    trees.slice(1).map((tree) => changedPaths(repoDir, trees[0] as string, tree)),
  );
  const paths = [...new Set(lists.flat())];
  if (!paths.length) return at;
  const far = await Promise.all(trees.map((tree) => distances(repoDir, tree, head, paths)));
  const files = await Promise.all(trees.map((tree) => filesAt(repoDir, tree, paths)));
  const kept = files[0] as Map<string, string>;
  const chosen = new Map<string, string | undefined>();
  for (const path of paths) {
    const away = far.map((each) => each.get(path) ?? 0);
    const nearest = away.indexOf(Math.min(...away));
    if (nearest > 0) chosen.set(path, files[nearest]?.get(path));
  }
  if (!chosen.size) return at;
  const base = await commitOf(repoDir, await withFiles(repoDir, at.base, chosen), [at.base]);
  if (at.marked === at.base) return { base, marked: base };
  // A file its other parts clash in keeps the marks of that clash.
  const marks = await filesAt(repoDir, at.marked, [...chosen.keys()]);
  const plain = new Map([...chosen].filter(([path]) => marks.get(path) === kept.get(path)));
  if (!plain.size) return { base, marked: at.marked };
  const marked = await withFiles(repoDir, at.marked, plain);
  return { base, marked: await commitOf(repoDir, marked, [at.marked]) };
}

/** How many lines set each of `paths` in `tree` apart from `head`'s, one more where any does. */
async function distances(
  repoDir: string,
  tree: string,
  head: string,
  paths: readonly string[],
): Promise<Map<string, number>> {
  const said = await git(
    repoDir,
    ["diff-tree", "-r", "-z", "--numstat", "--no-renames", tree, head],
    {
      trim: false,
    },
  );
  const asked = new Set(paths);
  return new Map(
    said.split("\0").flatMap((entry) => {
      const [added, deleted, ...path] = entry.split("\t");
      const at = path.join("\t");
      // Git counts no lines of a binary file.
      return asked.has(at)
        ? [[at, 1 + (Number(added) || 0) + (Number(deleted) || 0)] as const]
        : [];
    }),
  );
}

/** Each of `paths` that `tree` holds, as `update-index --index-info` takes it. */
async function filesAt(
  repoDir: string,
  tree: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const listed = await git(repoDir, ["ls-tree", "-r", "-z", "--full-tree", tree, "--", ...paths], {
    env: { GIT_LITERAL_PATHSPECS: "1" },
    trim: false,
  });
  return new Map(
    listed.split("\0").flatMap((entry) => {
      const [, mode, object, path] = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]*)$/.exec(entry) ?? [];
      return mode && object && path ? [[path, `${mode} ${object}`] as const] : [];
    }),
  );
}

/**
 * Those of `versions` whose work is under the head, nearest first: by their
 * own ids, or replayed by a rebase, which gives every commit a new one.
 */
async function versionsUnder(
  repoDir: string,
  { head, main, versions }: { head: string; main: string; versions: readonly ApprovedVersion[] },
  landed: readonly string[],
): Promise<string[]> {
  const named = [...new Set(versions.map((version) => version.head))];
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
    for (const version of await readableCommits(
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
    if (taken.has(last.sha) || !(await holdsAll(repoDir, last.sha, version, landed))) continue;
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
  const said = await git(
    repoDir,
    [
      "log",
      "--topo-order",
      "--no-show-signature",
      "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%s",
      ...args,
    ],
    { env: NO_LAZY_FETCH },
  );
  return said
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", parents = "", ...mark] = line.split("\0");
      return { sha, parents: parents.split(" ").filter(Boolean), mark: mark.join("\0") };
    });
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
 * clash the rebase settled. The work of `landed` under the version is not
 * looked for there, since the default branch has it.
 */
async function holdsAll(
  repoDir: string,
  at: string,
  version: string,
  landed: readonly string[],
): Promise<boolean> {
  const merged = await mergeOf(repoDir, await holding(repoDir, at, version, landed), version);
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

/** One commit holding both, twice over: each clash `settled`, and each left marked (`Joined`). */
async function joined(
  repoDir: string,
  ours: Pick<Joined, "base" | "marked">,
  theirs: string,
  how: { head: string; landed: readonly string[]; settles: boolean },
): Promise<Pick<Joined, "base" | "marked">> {
  const base = await joinedOnto(repoDir, ours.base, theirs, how);
  if (ours.marked !== ours.base)
    return {
      base: base.commit,
      marked: (await joinedOnto(repoDir, ours.marked, theirs, how)).marked,
    };
  return { base: base.commit, marked: base.marked };
}

/** `commit` is `ours` alone where this git cannot settle a clash, which `marked` then still shows. */
async function joinedOnto(
  repoDir: string,
  ours: string,
  theirs: string,
  { head, landed, settles }: { head: string; landed: readonly string[]; settles: boolean },
): Promise<{ commit: string; marked: string }> {
  const alone = (commit: string) => ({ commit, marked: commit });
  if (await isAncestor(repoDir, theirs, ours)) return alone(ours);
  if (await isAncestor(repoDir, ours, theirs)) return alone(theirs);
  const into = await holding(repoDir, ours, theirs, landed);
  const plain = await mergeOf(repoDir, into, theirs);
  if (!plain) return alone(ours);
  if (!plain.clashing.size) return alone(await commitOf(repoDir, plain.tree, [into, theirs]));
  // Git before 2.43 takes no strategy option here, so it joins only what does not clash.
  const merged = await mergeOf(repoDir, into, theirs, ["-X", "ours"]);
  const commit = merged
    ? await commitOf(repoDir, await settled(repoDir, merged, head), [into, theirs])
    : ours;
  if (settles) return alone(commit);
  return { commit, marked: await commitOf(repoDir, plain.tree, [into, theirs]) };
}

/**
 * `ours`, made to say it holds each of `landed` that `theirs` is built on. A
 * squash merge names none of the commits it merged, so without this git would
 * merge their work in again, what `ours` has since removed of it included.
 */
async function holding(
  repoDir: string,
  ours: string,
  theirs: string,
  landed: readonly string[],
): Promise<string> {
  const under = await heldIn(repoDir, landed, theirs);
  return under.size ? commitOf(repoDir, `${ours}^{tree}`, [ours, ...under]) : ours;
}

/**
 * A merge's tree without the clashing files that `head` does not hold. Where
 * one side deleted a file the other edited, git keeps the edited file whichever
 * side is to win, and a change that settled it by the deletion deleted nothing
 * of its own.
 */
async function settled(
  repoDir: string,
  { tree, clashing }: { tree: string; clashing: ReadonlySet<string> },
  head: string,
): Promise<string> {
  if (!clashing.size) return tree;
  const listed = await git(
    repoDir,
    ["ls-tree", "-z", "--name-only", "--full-tree", head, "--", ...clashing],
    { env: { GIT_LITERAL_PATHSPECS: "1" }, trim: false },
  );
  const kept = new Set(listed.split("\0"));
  const gone = [...clashing].filter((path) => !kept.has(path));
  if (!gone.length) return tree;
  return withFiles(repoDir, tree, new Map(gone.map((path) => [path, undefined])));
}

/** `tree` with each of `files` as named (`filesAt`), or without it. */
async function withFiles(
  repoDir: string,
  tree: string,
  files: ReadonlyMap<string, string | undefined>,
): Promise<string> {
  const index = resolve(
    repoDir,
    await git(repoDir, [
      "rev-parse",
      "--git-path",
      `infinitary-stacked-${randomUUID().slice(0, 8)}.index`,
    ]),
  );
  const env = { GIT_INDEX_FILE: index };
  const none = "0".repeat((await git(repoDir, ["rev-parse", `${tree}^{tree}`])).length);
  try {
    await git(repoDir, ["read-tree", tree], { env });
    // Mode 0 takes a path out; `--force-remove` refuses a clone with no work tree, as another computer's is.
    await git(repoDir, ["update-index", "-z", "--index-info"], {
      env,
      input: [...files].map(([path, file]) => `${file ?? `0 ${none}`}\t${path}\0`).join(""),
    });
    return await git(repoDir, ["write-tree"], { env });
  } finally {
    await rm(index, { force: true });
  }
}

/** A commit of `tree` that no branch names, with the same id each time it is made of the same parts. */
export function commitOf(
  repoDir: string,
  tree: string,
  parents: readonly string[],
): Promise<string> {
  // i18n-exempt: the message of a commit no branch names, never shown to a person
  return git(
    repoDir,
    ["commit-tree", tree, ...parents.flatMap((sha) => ["-p", sha]), "-m", "a change's own work"],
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
