import { hostWaitAfter } from "../../forge";

/** Commit ids kept, the oldest first to go: far more than the pull requests one home watches. */
const COMMITS_KEPT = 2000;

/**
 * What the app's reads of Bitbucket Cloud share. A forge is made anew for
 * each use, so the home keeps this one beside them (`startHomeForges`). It
 * forgets everything when the app quits.
 */
export class BitbucketShared {
  /** Each commit's full id by its repository and short id, which never changes. */
  private readonly commits = new Map<string, string>();
  /** The wait after a sign-in's newest refusal that named no time. */
  private readonly waits = new Map<string, { ms: number; until: number }>();

  commit(repository: string, short: string): string | undefined {
    return this.commits.get(`${repository} ${short}`);
  }

  keepCommit(repository: string, short: string, full: string): void {
    this.commits.set(`${repository} ${short}`, full);
    if (this.commits.size > COMMITS_KEPT)
      for (const oldest of this.commits.keys()) {
        this.commits.delete(oldest);
        break;
      }
  }

  /**
   * A call was refused with no time named: when to call again. Calls already
   * out when the first was refused share its wait; one refused after it waits
   * twice as long.
   */
  refused(signIn: string, now: number): number {
    const last = this.waits.get(signIn);
    if (last && now < last.until) return last.until;
    const ms = hostWaitAfter(last?.ms);
    this.waits.set(signIn, { ms, until: now + ms });
    return now + ms;
  }

  /** A call was answered: once the wait is over, the next refusal starts from the shortest again. */
  answered(signIn: string, now: number): void {
    const last = this.waits.get(signIn);
    if (last && now >= last.until) this.waits.delete(signIn);
  }
}
