import type { BatchRecord } from "@shared/batches";
import type { Said } from "@shared/i18n/said";
import type { RepoView } from "@shared/repos";
import { isSignInForgeFailure, isTransientForgeFailure } from "../forge";
import { hostSaid } from "../workspace/fetchFailure";
import { git, gitFailure, REMOTE_TIMEOUT_MS } from "../workspace/git";
import { lacking, NO_LAZY_FETCH } from "../workspace/localFetch";
import type { BatchesOptions } from "./batches";
import { failedRead, whileAt } from "./failedRead";
import { unanswered } from "./pushing";
import type { OpenVersion } from "./taskReads";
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
  /** Where the project lives, which each of `entries` was merged at. */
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
  openVersions: () => readonly OpenVersion[];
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
        return head && ref && refs.includes(ref) ? [[ref, head] as const] : [];
      }),
    );
  };
  const there = await heads(due.map(({ branch }) => branch));
  const stands = ({ branch, head }: LandedBranch) => there.get(`refs/heads/${branch}`) === head;
  answer.dropped.push(...due.filter((entry) => !stands(entry)));
  const standing = due.filter(stands);
  if (!standing.length) return answer;
  let open: ReadonlySet<string>;
  try {
    open = await openCommits(input, heads, network);
  } catch (caught) {
    input.failed(caught);
    return answer;
  }
  for (const entry of standing) {
    const { branch, head } = entry;
    const ref = `refs/heads/${branch}`;
    if (open.has(head)) continue;
    try {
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
 * The commits an open task's version holds and the branches work goes into do not. What those
 * branches hold is in every new branch, so it tells of no change built on it.
 */
async function openCommits(
  input: LandedInput,
  heads: (branches: readonly string[]) => Promise<Map<string, string>>,
  network: NonNullable<Parameters<typeof git>[2]>,
): Promise<ReadonlySet<string>> {
  const { repoDir, remote } = input;
  const open = input.openVersions();
  if (!open.length) return new Set();
  const missing = new Set(
    await lacking(
      repoDir,
      open.flatMap(({ head }) => head ?? []),
    ),
  );
  const away = open.filter(({ head }) => head && missing.has(head)).map(({ branch }) => branch);
  // A branch the host no longer has would fail the whole fetch.
  const found = away.length ? await heads(away) : new Map<string, string>();
  if (found.size)
    // No ref is written: a combine beside this look reads the ones the batches share.
    await git(
      repoDir,
      ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, ...found.keys()],
      network,
    );
  // A version is here with every commit it builds on, or not at all.
  const here = async (names: readonly string[]) => {
    const told = await git(repoDir, ["cat-file", "--batch-check=%(objectname)"], {
      env: NO_LAZY_FETCH,
      input: names.map((name) => `${name}\n`).join(""),
    });
    return told.split("\n").filter((line) => /^[0-9a-f]+$/.test(line));
  };
  const versions = await here([
    ...open.flatMap(({ branch, head }) => [...(head ? [head] : []), `refs/heads/${branch}`]),
    ...found.values(),
  ]);
  if (!versions.length) return new Set();
  const held = await here([...input.guarded].map((branch) => `refs/remotes/origin/${branch}`));
  const listed = await git(repoDir, ["rev-list", "--stdin"], {
    env: NO_LAZY_FETCH,
    input: [...versions, ...held.map((tip) => `^${tip}`)].map((line) => `${line}\n`).join(""),
  });
  return new Set(listed.split("\n"));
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

export type LandedOwner = {
  options: Pick<
    BatchesOptions,
    "repos" | "now" | "forgeFor" | "live" | "openWork" | "openVersions" | "landedBranches" | "note"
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
    if (!origin) return;
    const entries = (this.owner.record(repo.id).landedBranches ?? []).filter((entry) =>
      options.repos.sameAddress(entry.origin, origin),
    );
    if (!entries.length) return;
    const forge = options.forgeFor(repo);
    // Another project of this home may live at the same address.
    const here = () =>
      options.repos
        .list()
        .filter((other) => other.origin && options.repos.sameAddress(other.origin, origin));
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
      openVersions: () => here().flatMap((other) => options.openVersions?.(other) ?? []),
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
