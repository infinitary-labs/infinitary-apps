import { isAncestor, resolveCommit, reviewDiffBase } from "./changeReading";
import { forgeAuthRequired } from "./forgeAuth";
import { git, gitFailure, REMOTE_TIMEOUT_MS } from "./git";
import { landingBranch } from "./localLand";
import type { WorkspaceServiceOptions } from "./workspaceService";

/**
 * The ref a review measures a change from where that is not `origin`'s
 * default branch: a working branch, a task's own branch, or a branch at the
 * address a moved project's task follows.
 */
export class ReviewBases {
  constructor(
    private readonly options: Pick<
      WorkspaceServiceOptions,
      "workingBranch" | "fetchTimeoutMs" | "knownHosts" | "landsLocally"
    >,
    private readonly fetchDefaultBranch: (
      repoDir: string,
      branch: string,
      remoteName?: string,
    ) => Promise<void>,
  ) {}

  /**
   * The ref a review measures from on a computer told the project's working
   * branch, as `reviewDiffBase` names it, brought up to date first when the
   * reading is compared with another. A failed fetch reads it as last fetched.
   */
  async workingReviewBase(repoDir: string, workingBranch: string, fetch: boolean): Promise<string> {
    if (fetch) await this.fetchDefaultBranch(repoDir, workingBranch).catch(() => undefined);
    return reviewDiffBase(repoDir, undefined, workingBranch);
  }

  /**
   * The local branch a task's merge lands in (`landingBranch`), as a full
   * ref, where its own delivery keeps its merges on this computer
   * (`landsLocally`) and that branch is where a
   * start takes it from: `origin`'s copy missing or behind it, as
   * `StartBases.dispatchBase` reads it. `origin`'s copy of a local task's
   * branch falls behind with each local merge, so measuring from it counts
   * merged work as the change's own (#1577); where `origin` is ahead or has
   * moved apart, a start takes `origin`'s, and the local branch would count
   * `origin`'s newer commits instead. Undefined for a task that opens a pull
   * request, whose merge publishes from `origin`'s copy whatever its project
   * is set to, and where the branch cannot be read, so the reader keeps
   * `reviewDiffBase`.
   */
  async landingReviewBase(
    repoDir: string,
    taskId: string,
    workingBranch?: string | null,
  ): Promise<string | undefined> {
    if (!this.options.landsLocally?.(repoDir, taskId)) return undefined;
    const into = await landingBranch(repoDir, workingBranch).catch(() => "");
    if (!into) return undefined;
    const local = `refs/heads/${into}`;
    const hosted = await resolveCommit(repoDir, `refs/remotes/origin/${into}`);
    if (hosted && !(await isAncestor(repoDir, hosted, local))) return undefined;
    return local;
  }

  /**
   * The ref a task's change is measured from in place of its project's,
   * passed as the readers' `defaultBranch`: the local branch a local-only
   * task's merge lands in (`landingReviewBase`), else the branch its work
   * goes into when that is other than its project's (docs/forge.md, "A
   * task's own branch"); undefined when it follows its project.
   */
  async taskReviewBase(
    repoDir: string,
    taskId: string,
    fetch: boolean,
  ): Promise<string | undefined> {
    const own = this.options.workingBranch?.(repoDir, taskId)?.trim();
    const landing = await this.landingReviewBase(repoDir, taskId, own);
    if (landing) return landing;
    if (!own || own === this.options.workingBranch?.(repoDir)?.trim()) return undefined;
    return this.workingReviewBase(repoDir, own, fetch);
  }

  /**
   * The branch a review of a task's branch is measured from when
   * the branch's own remote names another project than this clone's
   * `origin`. A task that started before its project moved stays in the
   * clone it started in, whose `origin` still names the former address for
   * every other task there, while the task's own remote follows the
   * approved one (docs/helper.md, "Independent reviews"). That remote's
   * copy of the project's working branch when one is named, else its
   * declared default branch, is fetched into the remote's own tracking ref,
   * never `origin`'s, and named. Undefined when the branch follows
   * `origin`, whose branch the review reads as before. A failed read falls
   * back to that branch as this computer last read it; with none, it
   * throws, rather than measure against the former project.
   */
  async routedReviewBase(
    repoDir: string,
    branch: string,
    /** The project's working branch, read at that remote in place of its declared default. */
    workingBranch?: string,
  ): Promise<string | undefined> {
    const remote = await git(repoDir, ["config", "--get", `branch.${branch}.remote`]).catch(
      () => "",
    );
    if (!remote || remote === "origin" || remote === ".") return undefined;
    const address = (name: string) =>
      git(repoDir, ["ls-remote", "--get-url", "--", name]).catch(() => "");
    const routed = await address(remote);
    if (!routed || routed === (await address("origin"))) return undefined;
    const working = workingBranch?.trim();
    if (working) {
      const ref = `refs/remotes/${remote}/${working}`;
      try {
        await this.fetchDefaultBranch(repoDir, working, remote);
        return ref;
      } catch (caught) {
        // As for the default branch below: the branch as this computer last read it.
        if (await resolveCommit(repoDir, ref)) return ref;
        throw (
          forgeAuthRequired(routed, caught, this.options.knownHosts?.() ?? []) ??
          new Error(
            `${working} at the project's approved address could not be read, so the review has nothing to measure from: ${gitFailure(caught)}`,
          )
        );
      }
    }
    const head = `refs/remotes/${remote}/HEAD`;
    try {
      const declared = await git(repoDir, ["ls-remote", "--symref", "--", remote, "HEAD"], {
        timeoutMs: this.options.fetchTimeoutMs ?? REMOTE_TIMEOUT_MS,
        env: { GIT_TERMINAL_PROMPT: "0" },
      });
      const name = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(declared)?.[1];
      if (!name) throw new Error("The project's approved address declares no default branch.");
      await this.fetchDefaultBranch(repoDir, name, remote);
      await git(repoDir, ["symbolic-ref", head, `refs/remotes/${remote}/${name}`]);
      return `refs/remotes/${remote}/${name}`;
    } catch (caught) {
      const kept = await git(repoDir, ["symbolic-ref", "--quiet", head]).catch(() => "");
      if (kept && (await resolveCommit(repoDir, kept))) return kept;
      throw (
        forgeAuthRequired(routed, caught, this.options.knownHosts?.() ?? []) ??
        new Error(
          `The default branch at the project's approved address could not be read, so the review has nothing to measure from: ${gitFailure(caught)}`,
        )
      );
    }
  }
}
