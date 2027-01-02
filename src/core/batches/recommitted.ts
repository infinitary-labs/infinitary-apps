import type { BatchMember } from "@shared/batches";
import { git } from "../workspace/git";
import { memberCommit } from "./combine";

/**
 * `members`' commits written again in order on `onto` in one git process, with none merged again
 * and each byte for byte as the batch's own combine would write it there: each with the tree
 * `trees` names for it (`carriedTrees`), or else the files it holds, where `onto` holds the files
 * they stood on before or only a member's story words changed.
 */
export async function recommitted(input: {
  repoDir: string;
  onto: string;
  members: readonly BatchMember[];
  trees?: readonly string[];
  /** The commits' date (epoch ms). */
  at: number;
  /** The ref that keeps the last one. */
  keep: string;
}): Promise<BatchMember[]> {
  const { repoDir, members, keep } = input;
  if (!members.length) {
    await git(repoDir, ["update-ref", keep, input.onto]);
    return [];
  }
  const trees =
    input.trees ??
    (await git(repoDir, ["rev-parse", ...members.map(({ commit }) => `${commit}^{tree}`)])).split(
      "\n",
    );
  const date = `${Math.floor(input.at / 1000)} +0000`;
  const asked: string[] = [];
  for (const [index, member] of members.entries()) {
    const before = index ? `:${index}` : input.onto;
    const { parents, words } = await memberCommit(repoDir, before, member);
    const by = await personLine(repoDir, words, date);
    const message = words.message.endsWith("\n") ? words.message : `${words.message}\n`;
    // i18n-exempt: commands git reads
    asked.push(
      ...[`commit ${keep}`, `mark :${index + 1}`, `author ${by}`, `committer ${by}`],
      ...[`data ${Buffer.byteLength(message)}`, message],
      ...[`from ${parents[0]}`, ...parents.slice(1).map((parent) => `merge ${parent}`)],
      // The whole of its files at once.
      `M 040000 ${trees[index]} ""`,
      `get-mark :${index + 1}`,
    );
  }
  // Each commit stays an object of its own, as `commit-tree` leaves one, and no pack is written.
  const heads = await git(
    repoDir,
    ["-c", "fastimport.unpackLimit=100000", "fast-import", "--quiet", "--force", "--done"],
    { input: `${[...asked, "done"].join("\n")}\n` },
  );
  const written = heads.split("\n");
  return members.map((member, index) => ({ ...member, commit: written[index] as string }));
}

/**
 * A person as `commit-tree` writes them. Git drops some characters from a name, and which ones
 * hangs on its version, so git itself writes one that holds any it may drop.
 */
const personLine = async (
  repoDir: string,
  { name, email }: { name: string; email: string },
  date: string,
) =>
  [name, email].some((text) => /^[\0- .,:;<>"\\']|[\0- .,:;<>"\\']$|[\n<>]/.test(text))
    ? git(repoDir, ["var", "GIT_AUTHOR_IDENT"], {
        env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
      })
    : `${name} <${email}> ${date}`;

/**
 * The tree of each of `commits`, which stand on `from` one on the other, carried onto `onto`: what
 * it changed since `from`, merged there, all in one git process. They end before the first that
 * clashes there or that adds nothing any more. Undefined where git cannot answer, as one older
 * than 2.40 cannot, so the caller tries those changes one at a time instead.
 */
export async function carriedTrees(
  repoDir: string,
  from: string,
  onto: string,
  commits: readonly string[],
): Promise<string[] | undefined> {
  const [first, merged] = await Promise.all([
    git(repoDir, ["rev-parse", `${onto}^{tree}`]),
    mergedTrees(
      repoDir,
      commits.map((commit) => `${from} -- ${onto} ${commit}`),
    ),
  ]);
  if (!merged) return undefined;
  const trees: string[] = [];
  for (const tree of merged) {
    if (tree === undefined || tree === (trees.at(-1) ?? first)) break;
    trees.push(tree);
  }
  return trees;
}

/**
 * The places among `carried` of each that does not hold all of its own version: `merge`, which
 * merges that version in again (a `merge-tree --stdin` line), clashes or reads otherwise than
 * `tree`. All of them where git cannot answer.
 */
export async function shortVersions(
  repoDir: string,
  carried: readonly { merge: string; tree: string }[],
): Promise<number[]> {
  if (!carried.length) return [];
  const trees = await mergedTrees(
    repoDir,
    carried.map(({ merge }) => merge),
  );
  return carried.flatMap(({ tree }, place) => (trees?.[place] === tree ? [] : [place]));
}

/** Which of `versions` this clone no longer holds. */
export async function unreadableAmong(
  repoDir: string,
  versions: readonly string[],
): Promise<Set<string>> {
  const asked = [...new Set(versions)];
  const answers = await git(repoDir, ["cat-file", "--batch-check=%(objecttype)"], {
    input: asked.map((version) => `${version}^{commit}\n`).join(""),
  });
  const lines = answers.split("\n");
  return new Set(asked.filter((_, place) => lines[place] !== "commit"));
}

/**
 * Which of `heads` edited a file that reads otherwise on `onto` than on `from`. Only such a version
 * can lose a part by being carried from one to the other, so only these need `shortVersions`,
 * whose merges take seconds in all where many changes edited the same large files. One of `starts`
 * is read as its difference from there, and no file in `besides` counts for its version.
 */
export async function editedWhereMoved(
  repoDir: string,
  from: string,
  onto: string,
  heads: readonly string[],
  {
    starts = {},
    besides = {},
  }: {
    starts?: Readonly<Record<string, string>>;
    besides?: Readonly<Record<string, readonly string[]>>;
  } = {},
): Promise<Set<string>> {
  const started = Object.entries(starts);
  const all = [...heads, ...started.map(([head]) => head)];
  if (!all.length) return new Set();
  const read = await Promise.all([
    git(repoDir, ["diff", "--name-only", "--no-renames", "-z", from, onto], { trim: false }),
    // A merge names each file it settled otherwise than git would, one it kept whole from its own
    // side against the other's edit included.
    heads.length
      ? git(
          repoDir,
          [
            ...["log", "--stdin", "-z", "--format=%x01%H%x20%P%x02", "--name-only", "--no-renames"],
            ...["--diff-merges=remerge", `^${onto}`],
          ],
          { input: `${heads.join("\n")}\n`, trim: false },
        )
      : "",
    started.length
      ? git(repoDir, ["diff-tree", "--stdin", "-r", "-z", "--name-only", "--no-renames"], {
          input: started.map(([head, start]) => `${head} ${start}\n`).join(""),
          trim: false,
        })
      : "",
  ]).catch(() => undefined);
  // Git lists none where this clone lost one of them; `shortVersions` reads none then either, so
  // all of them are tried again.
  if (!read) return new Set(all);
  const [differing, history, differences] = read;
  const moved = new Set(differing.split("\0").filter(Boolean));
  const commits = new Map(
    history
      .split("\x01")
      .slice(1)
      .map((entry) => {
        const [ids = "", names = ""] = entry.split("\x02");
        const [id = "", ...parents] = ids.split(" ").filter(Boolean);
        // Git says nothing of a merge of more than two parents.
        const edited =
          parents.length > 2 || names.split("\0").map((path) => path.replace(/^\n/, ""));
        return [id, { parents, edited }] as const;
      }),
  );
  const reached = (head: string, paths: readonly string[]) =>
    paths.some((path) => moved.has(path) && !besides[head]?.includes(path));
  const edits = (head: string) => {
    const seen = new Set([head]);
    for (const id of seen) {
      const commit = commits.get(id);
      if (commit && (commit.edited === true || reached(head, commit.edited))) return true;
      for (const parent of commit?.parents ?? []) seen.add(parent);
    }
    return false;
  };
  // Each version that differs from its start is named before the files it differs in.
  const differs = new Map<string, string[]>();
  let named = "";
  for (const field of differences.split("\0").filter(Boolean)) {
    if (field in starts) named = field;
    else differs.set(named, [...(differs.get(named) ?? []), field]);
  }
  return new Set([
    ...heads.filter(edits),
    ...started.flatMap(([head]) => (reached(head, differs.get(head) ?? []) ? [head] : [])),
  ]);
}

/**
 * The tree of each of `merges` (`merge-tree --stdin` lines), undefined for one that clashes; none
 * where git cannot answer them all.
 */
async function mergedTrees(
  repoDir: string,
  merges: readonly string[],
): Promise<(string | undefined)[] | undefined> {
  const output = await git(repoDir, ["merge-tree", "--stdin", "--name-only", "--no-messages"], {
    input: merges.map((merge) => `${merge}\n`).join(""),
    trim: false,
  }).catch(() => undefined);
  if (output === undefined) return undefined;
  // Each merge reads `status NUL tree NUL`, a clash's paths each ending in NUL, then one NUL.
  const fields = output.split("\0");
  const trees: (string | undefined)[] = [];
  for (let at = 0; trees.length < merges.length; at += 1) {
    const [status, tree] = [fields[at], fields[at + 1]];
    if (!status || !tree) return undefined;
    trees.push(status === "1" ? tree : undefined);
    at = fields.indexOf("", at + 2);
    if (at < 0) return undefined;
  }
  return trees;
}

/** Whether two versions this clone holds have the same files. */
export async function sameFiles(repoDir: string, first: string, second: string): Promise<boolean> {
  const [one, other] = (
    await git(repoDir, ["rev-parse", `${first}^{tree}`, `${second}^{tree}`])
  ).split("\n");
  return one === other;
}
