import type { BatchRecord } from "@shared/batches";
import { forgeOf } from "@shared/forge";
import type { Said } from "@shared/i18n/said";
import type { RepoView } from "@shared/repos";
import { isSignInForgeFailure, isTransientForgeFailure } from "../forge";
import { hostSaid } from "../workspace/fetchFailure";
import { git, gitFailure, REMOTE_TIMEOUT_MS } from "../workspace/git";
import type { BatchesOptions } from "./batches";
import { failedRead, whileAt } from "./failedRead";
import { unanswered } from "./pushing";
import type { OpenWork } from "./taskReads";
import { outsideTurn } from "./turns";
import { BATCH_WORDS } from "./words";

/**
 * The branches of changes a batch merged (docs/forge.md, "Branches of merged changes"). Each goes
 * from where the project lives once its task closed, by a Git push that deletes it only at the
 * version the batch merged: a host's own delete names no version, so it could take a later push.
 */

export type LandedBranch = NonNullable<BatchRecord["landedBranches"]>[number];

/** How long after a host's refusal the next try waits. */
export const REFUSED_RETRY_MS = 24 * 60 * 60_000;
/** How long after the first refusal a branch is left to the project for good. */
export const REFUSED_KEPT_MS = 7 * 24 * 60 * 60_000;

export type LandedInput = {
  repoDir: string;
  /** The address each of `entries` was merged at. */
  remote: string;
  entries: readonly LandedBranch[];
  now: number;
  /** Branches that are never a change's own: the default branch and the ones work goes into. */
  guarded: ReadonlySet<string>;
  /** Whether the records still need the branch. Read again right before the delete. */
  kept: (entry: LandedBranch) => boolean;
  /** Whether the host has an open request from the branch or into it. */
  requested: (branch: string) => Promise<boolean>;
  /** The open tasks' versions, any of which may sit on a merged one with no record saying so. */
  openWork: () => readonly OpenWork[];
  /** A read or a delete that got no answer: the branch stays, and the next look tries again. */
  failed: (caught: unknown) => void;
  /** Bound on each command that reaches the host; a test shortens it. */
  timeoutMs?: number;
};

export type LandedAnswer = {
  removed: LandedBranch[];
  /** Left for good: moved, already gone, guarded, or refused for too long. */
  dropped: LandedBranch[];
  refused: { entry: LandedBranch; words: string }[];
};

/** Deletes each merged branch nothing needs any more. */
export async function removeLanded(input: LandedInput): Promise<LandedAnswer> {
  const { repoDir, remote, now } = input;
  const answer: LandedAnswer = { removed: [], dropped: [], refused: [] };
  const due: LandedBranch[] = [];
  for (const entry of input.entries) {
    const { refused } = entry;
    if (input.guarded.has(entry.branch) || (refused && now - refused.since >= REFUSED_KEPT_MS))
      answer.dropped.push(entry);
    else if (!(refused && now - refused.tried < REFUSED_RETRY_MS) && !input.kept(entry))
      due.push(entry);
  }
  if (!due.length) return answer;
  const network = {
    env: { GIT_TERMINAL_PROMPT: "0" },
    timeoutMs: input.timeoutMs ?? REMOTE_TIMEOUT_MS,
  };
  const heads = async (branches: readonly string[]): Promise<Map<string, string>> => {
    const refs = branches.map((branch) => `refs/heads/${branch}`);
    const listed = await git(repoDir, ["ls-remote", "--refs", remote, ...refs], network);
    // git matches a listed name at the end of a longer one too, so each is read whole.
    return new Map(
      listed.split("\n").flatMap((row) => {
        const [head, ref] = row.split("\t");
        return head && ref ? [[ref, head] as const] : [];
      }),
    );
  };
  const there = await heads(due.map(({ branch }) => branch));
  for (const entry of due) {
    const { branch, head } = entry;
    const ref = `refs/heads/${branch}`;
    if (there.get(ref) !== head) {
      answer.dropped.push(entry);
      continue;
    }
    try {
      if (await carried(input, head, network)) continue;
      if (await input.requested(branch)) continue;
    } catch (caught) {
      input.failed(caught);
      // No other branch's read would fare better.
      if (isSignInForgeFailure(caught) || isTransientForgeFailure(caught)) break;
      continue;
    }
    if (input.kept(entry)) continue;
    try {
      // The lease keeps a branch that moved since it was listed.
      await git(
        repoDir,
        ["push", "--quiet", `--force-with-lease=${ref}:${head}`, remote, `:${ref}`],
        network,
      );
      answer.removed.push(entry);
    } catch (caught) {
      // A delete whose answer was lost can still have landed, and one the lease stopped found a push.
      const now = await heads([branch]).catch(() => undefined);
      if (now && now.get(ref) !== head) answer[now.has(ref) ? "dropped" : "removed"].push(entry);
      else if (now && !unanswered(caught))
        answer.refused.push({ entry, words: hostSaid(caught) || refusal(caught) });
      else
        input.failed(
          // i18n-exempt: for the app's log, never shown to a person
          whileAt(caught, `deleting the merged branch ${branch}, which the next look tries again`),
        );
    }
  }
  return answer;
}

/** Git's own reason for a branch the host left, such as a protected one's hook. */
function refusal(caught: unknown): string {
  const { stderr } = caught as { stderr?: unknown };
  const reason = /^ ! \[remote rejected\].*\((.+)\)$/m.exec(
    typeof stderr === "string" ? stderr : "",
  );
  return reason?.[1] ?? gitFailure(caught);
}

/**
 * Whether an open task's version builds on `head`. One the branch work goes into already holds is
 * in every new branch, so nothing there tells of a change built on it.
 */
async function carried(
  input: LandedInput,
  head: string,
  network: NonNullable<Parameters<typeof git>[2]>,
): Promise<boolean> {
  const { repoDir, remote } = input;
  const holds = (version: string) =>
    git(repoDir, ["merge-base", "--is-ancestor", head, version]).then(
      () => true,
      (caught: unknown) => {
        if ((caught as { code?: unknown }).code === 1) return false;
        throw caught;
      },
    );
  const here = (version: string) =>
    git(repoDir, ["rev-parse", "--quiet", "--verify", `${version}^{commit}`]).then(
      (sha) => sha.trim(),
      () => undefined,
    );
  const local = await here(head);
  for (const branch of input.guarded) {
    const tip = local && (await here(`refs/remotes/origin/${branch}`));
    if (tip && (await holds(tip))) return false;
  }
  for (const { branch, head: pushed } of input.openWork()) {
    if (pushed === head) return true;
    if (pushed && !(await here(pushed)))
      // No ref is written: a combine beside this look reads the ones the batches share.
      await git(
        repoDir,
        ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, `refs/heads/${branch}`],
        network,
      ).catch((caught: unknown) => {
        // i18n-exempt: git's own words, matched and never shown
        if (!gitFailure(caught).includes("couldn't find remote ref")) throw caught;
      });
    // A commit that is here comes with every commit it builds on.
    if (!(local ?? (await here(head)))) continue;
    for (const version of [pushed, `refs/heads/${branch}`]) {
      const sha = version && (await here(version));
      if (sha && (await holds(sha))) return true;
    }
  }
  return false;
}

/** The list once an answer is on it; undefined when nothing is left to delete. */
export function afterLook(
  entries: readonly LandedBranch[],
  { removed, dropped, refused }: LandedAnswer,
  now: number,
): LandedBranch[] | undefined {
  const same = (a: LandedBranch) => (b: LandedBranch) =>
    a.branch === b.branch && a.head === b.head && a.origin === b.origin;
  const told = new Set(refused.map(({ entry }) => entry.batch));
  const left = entries
    .filter((entry) => ![...removed, ...dropped].some(same(entry)))
    .map(
      (entry): LandedBranch => ({
        ...entry,
        ...(refused.some((one) => same(entry)(one.entry))
          ? { refused: { since: entry.refused?.since ?? now, tried: now } }
          : {}),
        ...(told.has(entry.batch) ? { told: true as const } : {}),
      }),
    );
  return left.length ? left : undefined;
}

/** One project's address, however git is told to reach it. */
function addressOf(origin: string | null | undefined): string | undefined {
  const { host, owner, name } = forgeOf(origin);
  return host && owner && name
    ? JSON.stringify([host, owner.toLowerCase(), name.toLowerCase()])
    : (origin ?? undefined);
}

type LandedOwner = {
  options: Pick<
    BatchesOptions,
    "repos" | "now" | "forgeFor" | "live" | "openWork" | "landedBranches" | "note"
  >;
  failed: (repoId: string, caught: unknown) => void;
  /** One short turn at a project's record. */
  turn: (repoId: string, work: () => Promise<void>) => Promise<void>;
  record: (repoId: string) => BatchRecord;
  save: (repoId: string, record: BatchRecord) => BatchRecord;
};

export class LandedBranches {
  private readonly looks = new Map<string, Promise<void>>();

  constructor(private readonly owner: LandedOwner) {}

  /**
   * Look at a project's merged branches beside its pass: each takes several calls of the host,
   * and an approval waits for the pass's turn.
   */
  look(repo: RepoView): void {
    if (this.looks.has(repo.id)) return;
    const look = outsideTurn(() => this.run(repo))
      .catch((caught: unknown) => this.owner.failed(repo.id, caught))
      .finally(() => this.looks.delete(repo.id));
    this.looks.set(repo.id, look);
  }

  /** The end of the look under way for a project, or now with none. */
  settled(repoId: string): Promise<void> {
    return this.looks.get(repoId) ?? Promise.resolve();
  }

  private async run(repo: RepoView): Promise<void> {
    const { options } = this.owner;
    const { origin } = repo;
    const entries = (this.owner.record(repo.id).landedBranches ?? []).filter(
      (entry) => entry.origin === origin,
    );
    if (!origin || !entries.length) return;
    const forge = options.forgeFor(repo);
    // Another project of this home may live at the same address.
    const address = addressOf(origin);
    const here = () => options.repos.list().filter((other) => addressOf(other.origin) === address);
    const openWork = () => here().flatMap((other) => options.openWork?.(other) ?? []);
    const now = options.now();
    const answer = await (options.landedBranches ?? removeLanded)({
      repoDir: repo.path,
      remote: origin,
      entries,
      now,
      guarded: new Set([
        await forge.defaultBranch(),
        ...here().flatMap(({ workingBranch }) => workingBranch?.trim() || []),
      ]),
      kept: ({ taskId, branch }) =>
        options.live(taskId) ||
        openWork().some(
          (work) =>
            work.branch === branch ||
            work.into === branch ||
            work.onBranch === branch ||
            work.onTask === taskId,
        ) ||
        here().some(({ batch }) =>
          [...(batch?.line ?? []), ...(batch?.open?.members ?? [])].some(
            (change) =>
              change.branch === branch || change.base === branch || change.after === taskId,
          ),
        ),
      requested: async (branch) => {
        // i18n-exempt: for the app's log, never shown to a person
        if (!forge.hasChangeInto)
          throw new Error("this host cannot list the requests into a branch");
        return (await forge.changeFor(branch)) !== null || (await forge.hasChangeInto(branch));
      },
      openWork,
      failed: (caught) => console.warn(`[batches] ${repo.id}: ${failedRead(caught)}`),
    });
    if (!answer.removed.length && !answer.dropped.length && !answer.refused.length) return;
    await this.owner.turn(repo.id, async () => {
      const { landedBranches, ...record } = this.owner.record(repo.id);
      const untold = answer.refused.filter(({ entry }) => !entry.told);
      const left = afterLook(landedBranches ?? [], answer, now);
      this.owner.save(repo.id, { ...record, ...(left ? { landedBranches: left } : {}) });
      for (const number of new Set(untold.map(({ entry }) => entry.batch))) {
        const ofBatch = untold.filter(({ entry }) => entry.batch === number);
        options.note(this.refusedLine(repo, number, ofBatch));
      }
    });
    if (answer.removed.length)
      console.info(
        `[batches] ${repo.id}: removed the branches of merged changes ${answer.removed.map(({ branch }) => branch).join(", ")}`,
      );
  }

  private refusedLine(repo: RepoView, number: number, refused: readonly { words: string }[]): Said {
    const forge = this.owner.options.forgeFor(repo);
    const label = forge.label({ number, branch: "", headSha: "", url: null });
    const words = refused[0]?.words ?? "";
    return BATCH_WORDS.branchesKept(
      repo.name,
      forge.place ?? repo.name,
      label,
      refused.length,
      words,
    );
  }
}
