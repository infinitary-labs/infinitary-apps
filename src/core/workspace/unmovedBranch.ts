import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { USUAL_DEFAULT_BRANCHES } from "./changeReading";
import { git } from "./git";
import { saidNo } from "./gitProcess";
import type { DispatchBase } from "./workspaceService";

/**
 * Git's last answer to where a repository's default branch stands, given
 * again without starting git while the files git answers from are unchanged.
 * Only the look for a moved branch takes it, which runs every minute for
 * every registered repository and takes git several starts; an Apply and a
 * read before a run ask git.
 *
 * Git stays the only reader of those files: here they are only compared, so
 * any change to one, even one that moves nothing, asks git. No answer is kept
 * while configuration git may read from any other file, such as one the
 * repository's includes, could change it, nor one given after git failed at a
 * question.
 */
export class UnmovedBranches {
  private readonly answers = new Map<string, { sha: string; ref: string; files?: string }>();

  /** The commit, and whether it stayed: nothing git answers from changed since the last look. */
  async defaultCommit(
    repoDir: string,
    ask: () => Promise<DispatchBase>,
  ): Promise<{ sha: string; stayed: boolean }> {
    const last = this.answers.get(repoDir);
    // Read before git is asked: a branch that moves meanwhile then differs
    // from what is kept here, and the next look asks again.
    const files = last && (await filesBehind(repoDir, last.ref));
    if (last?.files !== undefined && last.files === files) return { sha: last.sha, stayed: true };
    const { sha, ref, ahead } = await ask();
    const known =
      files !== undefined &&
      last?.ref === ref &&
      // Where origin's pushes go says then which of the two counts.
      !ahead &&
      (await restsOnFiles(repoDir, { sha, ref }).catch(() => false));
    this.answers.set(repoDir, { sha, ref, ...(known ? { files } : {}) });
    return { sha, stayed: false };
  }

  forget(repoDir: string): void {
    this.answers.delete(repoDir);
  }
}

/** The branches the ref that answered was chosen from. */
const branchesFor = (ref: string) => [
  ...new Set([...USUAL_DEFAULT_BRANCHES, ref.replace(/^origin\//, "")]),
];

/**
 * Whether only the files `filesBehind` compares can change the commit. A
 * question git failed at counted as a no on the way to the answer, so git
 * shows here that it can read each tip the answer was chosen from, and a
 * failure is a no, too.
 *
 * It is never so where commits or files replace others, because any
 * configuration file may say whether git reads those. Else it is where
 * origin's branch is missing or at the same commit. Where the two differ, git
 * must say that the one here is not ahead, and the repository's own file must
 * name origin, whose branch counts only while git has one: no other file takes
 * that back.
 */
async function restsOnFiles(
  repoDir: string,
  { sha, ref }: { sha: string; ref: string },
): Promise<boolean> {
  // Git reads the whole commit to tell its tree, and fails where it cannot.
  const format = "--format=%(refname):%(objectname):%(tree)";
  const listed = await git(repoDir, [
    ...["for-each-ref", format, "refs/replace"],
    ...branchesFor(ref).flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]),
  ]);
  const tips = new Map<string, string | undefined>();
  for (const line of listed.split("\n")) {
    const [tip = "", commit] = line.split(":");
    if (tip.startsWith("refs/replace/")) return false;
    tips.set(tip, commit);
  }
  const name = ref.replace(/^origin\//, "");
  const [here, there] = [tips.get(`refs/heads/${name}`), tips.get(`refs/remotes/origin/${name}`)];
  if (sha !== (there ?? here)) return false;
  if (there === undefined || there === here) return true;
  // --local reads that one file, without those it includes, and fails where it
  // does not name origin.
  await git(repoDir, ["config", "--local", "--get-regexp", "^remote\\.origin\\."]);
  return (
    here === undefined ||
    git(repoDir, ["merge-base", "--is-ancestor", there, here]).then(() => false, saidNo)
  );
}

/**
 * The state of each file that decides the default branch and its commit,
 * given the ref that answered last; undefined where they are not all known,
 * which leaves every look to git: a commit read from HEAD itself may follow
 * any branch, a ref may stand for another one, and a linked working copy
 * keeps its files elsewhere.
 */
async function filesBehind(repoDir: string, ref: string): Promise<string | undefined> {
  const gitDir = join(repoDir, ".git");
  const own = await stat(gitDir).catch(() => undefined);
  if (ref === "HEAD" || !own?.isDirectory()) return undefined;
  const replaced = [
    ...["HEAD", "config", "config.worktree", "packed-refs", "reftable/tables.list"],
    // What a commit's history is, which says whether a branch is ahead.
    ...["shallow", "info/grafts", "refs/replace"],
  ];
  const states = replaced.map(async (name) => {
    const file = await stat(join(gitDir, name), { bigint: true }).catch(() => undefined);
    // Git replaces each of these files whole, which gives it a new inode, and
    // a file replaced in a folder changes the folder's times.
    return file ? [file.ino, file.size, file.mtimeNs, file.ctimeNs].join(" ") : "none";
  });
  const read = (name: string) => readFile(join(gitDir, name), "utf8").catch(() => "none");
  const named = await read("refs/remotes/origin/HEAD");
  // The ref is `origin/<branch>`, or a branch of this computer by its own name.
  const branches = new Set([...branchesFor(ref), ref]);
  // Git passes over the branch origin names where a tag, a branch here or a
  // ref of no kind has the same short name.
  branches.add(named.trim().replace(/^ref: refs\/remotes\//, ""));
  const refs = await Promise.all(
    [...branches].flatMap((name) => [
      read(`refs/${name}`),
      read(`refs/heads/${name}`),
      read(`refs/tags/${name}`),
      read(`refs/remotes/origin/${name}`),
    ]),
  );
  if (refs.some((text) => text.startsWith("ref:"))) return undefined;
  return [...(await Promise.all(states)), named, ...refs].join("\n");
}
