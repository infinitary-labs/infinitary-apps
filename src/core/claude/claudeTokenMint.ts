import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { ClaudeTokenMint, MintProblem } from "@shared/claudeTokenFolder";
import {
  checkAccountName,
  MintError,
  type MintFailure,
  mintAccount,
  type TokenSource,
} from "../../../scripts/setup-token-mint";
import { type MintInput, realSource } from "../../../scripts/setup-token-source";
import { hostPlatform } from "../platform";

/**
 * The guided add in Settings (docs/claude-client.md, "A folder of setup
 * tokens"): the same mint the script runs (`scripts/mint-setup-token.ts`),
 * driven from the window. The client prints a sign-in address, the person
 * opens it themselves and signs in on Claude's own page, and the token the
 * client prints is kept as `<account>.token` in the folder, mode 600.
 *
 * The app never sees a password. It sees the address (shown to the person)
 * and, when the page shows a code, the code the person pastes back, which it
 * hands to the client. The token goes from the client to the file; a job's
 * state names only an address, a digest and a plain reason.
 */

/** How long the person has to sign in. */
export const MINT_TIMEOUT_MS = 10 * 60 * 1000;

/** Finished jobs are forgotten after this; a window that polls late reads nothing. */
const KEEP_FINISHED_MS = 5 * 60 * 1000;

export type MintDeps = {
  /** The folder a token is kept in, read when a job starts. */
  folder: () => string;
  /** The Claude client's full path, or undefined when none is installed. */
  claude: () => Promise<string | undefined>;
  /** The environment the client starts from. */
  env: () => NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Makes the source that drives the client; a stand-in for tests. */
  source?: (options: { claude: string; input: MintInput; signal: AbortSignal }) => TokenSource;
  /** Said when a token is kept, so the folder is read again. */
  onKept?: () => void;
  now?: () => number;
};

type Job = {
  state: ClaudeTokenMint;
  abort: AbortController;
  listeners: Set<(text: Buffer | string) => void>;
  finishedAt?: number;
};

const PROBLEMS: Record<MintFailure, MintProblem> = {
  name: "name",
  token: "ended",
  write: "write",
  client: "client",
  timeout: "timeout",
  ended: "ended",
  other: "other",
};

/** One guided add at a time: two sign-ins on one terminal would mix up which code is whose. */
export class TokenMints {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly deps: MintDeps) {}

  /** Starts a guided add; the answer is the job's first state, with a problem when it could not start. */
  async start(account: string, replace: boolean): Promise<ClaudeTokenMint> {
    const refuse = (problem: MintProblem): ClaudeTokenMint => ({
      id: randomUUID(),
      account,
      state: "failed",
      problem,
    });
    this.forgetOld();
    if ((this.deps.platform ?? hostPlatform()) === "win32") return refuse("unsupported");
    try {
      checkAccountName(account);
    } catch {
      return refuse("name");
    }
    if ([...this.jobs.values()].some((job) => job.finishedAt === undefined)) return refuse("busy");
    const folder = this.deps.folder();
    if (!replace && (await exists(join(folder, `${account}.token`)))) return refuse("exists");
    const claude = await this.deps.claude();
    if (claude === undefined) return refuse("no-client");
    const job: Job = {
      state: { id: randomUUID(), account, state: "starting" },
      abort: new AbortController(),
      listeners: new Set(),
    };
    this.jobs.set(job.state.id, job);
    const input: MintInput = {
      subscribe: (listener) => {
        job.listeners.add(listener);
        return () => job.listeners.delete(listener);
      },
    };
    const real =
      this.deps.source?.({ claude, input, signal: job.abort.signal }) ??
      realSource(claude, MINT_TIMEOUT_MS, {
        env: this.deps.env(),
        input,
        signal: job.abort.signal,
      });
    const source: TokenSource = {
      mint: (handlers) =>
        real.mint({
          onUrl: (url) => {
            job.state = { ...job.state, state: "waiting", url };
            handlers.onUrl(url);
          },
        }),
    };
    void mintAccount({ account, poolDir: folder, source, log: () => undefined }).then(
      (made) => {
        job.state = { ...job.state, state: "done", digest: made.digest };
        job.finishedAt = (this.deps.now ?? Date.now)();
        this.deps.onKept?.();
      },
      (error: unknown) => {
        const cancelled = job.abort.signal.aborted;
        job.state = {
          id: job.state.id,
          account,
          state: "failed",
          problem: cancelled
            ? "cancelled"
            : error instanceof MintError
              ? PROBLEMS[error.kind]
              : "other",
        };
        job.finishedAt = (this.deps.now ?? Date.now)();
      },
    );
    return job.state;
  }

  poll(id: string): ClaudeTokenMint | undefined {
    this.forgetOld();
    return this.jobs.get(id)?.state;
  }

  /** The code the sign-in page showed, handed to the client as the person typed it. */
  code(id: string, code: string): ClaudeTokenMint | undefined {
    const job = this.jobs.get(id);
    if (job && job.finishedAt === undefined) {
      const text = `${code.trim()}\n`;
      for (const listener of job.listeners) listener(text);
    }
    return job?.state;
  }

  cancel(id: string): ClaudeTokenMint | undefined {
    const job = this.jobs.get(id);
    if (job && job.finishedAt === undefined) job.abort.abort();
    return job?.state;
  }

  private forgetOld(): void {
    const now = (this.deps.now ?? Date.now)();
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== undefined && now - job.finishedAt > KEEP_FINISHED_MS) {
        this.jobs.delete(id);
      }
    }
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}
