import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  CLAUDE_ACCOUNT_NAME_LENGTH,
  CLAUDE_SIGN_IN_ACCOUNT,
  type ClaudeAccountChange,
  type ClaudeAccountChanged,
  type ClaudeAccountMode,
  type ClaudeAccountProblem,
  type ClaudeAccountRow,
  type ClaudeAccountSave,
  type ClaudeAccountSaved,
  type ClaudeAccountsView,
  claudeAccountModeSchema,
} from "@shared/claudeAccounts";
import * as m from "@shared/i18n/messages.generated";
import type { SecretConsumer } from "@shared/secrets";
import { z } from "zod";
import type { IntegrationKeys } from "../integrations/secrets";
import type { SecretBroker } from "../secrets/brokers";
import { canonical, sha256 } from "../secrets/custody";
import {
  parseSetupToken,
  readSetupTokenFrom,
  registerAppSetupTokens,
  setupTokenDigest,
} from "./claudeSetupToken";
import { pickPoolToken, type TokenPool } from "./claudeTokenPool";

/** The accounts' one file in the app's data folder; this module is its only writer. */
export const CLAUDE_ACCOUNTS_FILE = "claude-accounts.json";

/** The broker a pasted token's use goes through (docs/secrets.md, "App sign-ins"). */
export const CLAUDE_ACCOUNT_BROKER = "claude-account";
const CLAUDE_ACCOUNT_CONSUMER = "claude-account" satisfies SecretConsumer;

/**
 * A kept token is read from Secrets at most this often: every read is a use
 * in Secrets' history, and a launch asks for the token several times a turn.
 */
export const CLAUDE_ACCOUNT_KEPT_MS = 5 * 60_000;

/** A file or program's token is read again after this long. */
const READ_AGAIN_MS = 30_000;

const refusalSchema = z.object({
  /** The digest of the token Claude refused; a replaced token has another, which ends the mark. */
  digest: z.string(),
  code: z.string().optional(),
  at: z.number(),
});

const accountSchema = z.object({
  id: z.string(),
  name: z.string(),
  plan: z.string().optional(),
  expiresAt: z.number().optional(),
  from: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("paste"), ref: z.string() }),
    z.object({ kind: z.literal("file"), path: z.string() }),
    z.object({ kind: z.literal("program"), command: z.array(z.string()) }),
  ]),
  refused: refusalSchema.optional(),
});
type Account = z.infer<typeof accountSchema>;

const savedSchema = z.object({
  mode: claudeAccountModeSchema,
  pinned: z.string().optional(),
  accounts: z.array(accountSchema),
});
type Saved = z.infer<typeof savedSchema>;

/** What asking Claude once on a token answered. */
export type ClaudeProbe =
  | { ok: true }
  | { ok: false; kind: "refused" | "signed-out"; said?: string }
  | { ok: false; kind: "unreachable" };

/** What Claude's own record says is holding the account: a refusal and the typed reason it gave. */
export type ClaudeStanding = { refused: boolean; said?: string; since?: number };

export type ClaudeAccountsDeps = {
  file: string;
  /** Absent on a run that keeps no Secrets: a pasted token then cannot be saved. */
  keys?: IntegrationKeys;
  /** Asks Claude once on this token; a stand-in for tests. */
  probe(token: string): Promise<ClaudeProbe>;
  /** What the Claude account's record says now, to mark the token in use refused. */
  standing(): ClaudeStanding;
  /** The person's word that a refusal may be tried again, passed to the account's record. */
  tryAgain(): void;
  /** The sign-in this computer's Claude Code holds, when it holds one: its plan, if the app read it. */
  signIn?: () => { plan?: string } | undefined;
  /** Whether a run's settings file names the tokens, which Settings then lists and never edits. */
  runSettings?: () => Promise<ClaudeAccountRow[] | undefined>;
  now?: () => number;
  readFile?: (path: string) => Promise<string>;
  readProgram?: (command: readonly string[]) => Promise<string | undefined>;
};

export type ClaudeAccounts = {
  view(): Promise<ClaudeAccountsView>;
  save(input: ClaudeAccountSave): Promise<ClaudeAccountSaved>;
  change(change: ClaudeAccountChange): Promise<ClaudeAccountChanged>;
  /** Every launch's token: the pinned account's, or the spread's pick. */
  read(): Promise<string | undefined>;
};

function emptyView(mode: ClaudeAccountMode = "pinned"): ClaudeAccountsView {
  return { mode, rows: [], canPaste: false, runSettings: false };
}

function load(file: string): { saved: Saved; unreadable: boolean } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (caught) {
    const absent = (caught as NodeJS.ErrnoException).code === "ENOENT";
    return { saved: { mode: "pinned", accounts: [] }, unreadable: !absent };
  }
  try {
    return { saved: savedSchema.parse(JSON.parse(text)), unreadable: false };
  } catch {
    // A file this build cannot read whole names nothing for certain: nothing is forgotten by it.
    return { saved: { mode: "pinned", accounts: [] }, unreadable: true };
  }
}

/**
 * The Claude accounts a person keeps in Settings (docs/claude-accounts.md):
 * a name, plan and expiry for each setup token and where it is read from.
 * A pasted token lives only in Secrets, a hidden entry the crew never
 * lists, read through a broker the person's saving was the consent for; a
 * file or a program is read where it is. The file this module writes names
 * no token. The pinned account is the only one a turn uses; spreading is an
 * explicit mode the person switches on.
 */
export function claudeAccounts(deps: ClaudeAccountsDeps): ClaudeAccounts {
  const now = deps.now ?? Date.now;
  const readText = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  const runProgram =
    deps.readProgram ?? ((command: readonly string[]) => readSetupTokenFrom(command));
  const loaded = load(deps.file);
  const saved = loaded.saved;
  const unreadable = loaded.unreadable;
  const kept = new Map<string, { at: number; token: string | undefined }>();
  /** The account and digest the last launch ran on, to put a refusal on the right row. */
  let lastUsed: { id: string; digest: string } | undefined;

  const persist = (): void => {
    if (unreadable && saved.accounts.length === 0) return;
    mkdirSync(dirname(deps.file), { recursive: true });
    const temp = `${deps.file}.${randomUUID()}.tmp`;
    writeFileSync(temp, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, deps.file);
  };

  const accountById = (id: string): Account | undefined =>
    saved.accounts.find((account) => account.id === id);

  /** The person chose this computer's own sign-in over every token they keep. */
  const onSignIn = (): boolean => saved.pinned === CLAUDE_SIGN_IN_ACCOUNT;

  const pinnedAccount = (): Account | undefined =>
    onSignIn() ? undefined : (accountById(saved.pinned ?? "") ?? saved.accounts[0]);

  const tokenOf = async (account: Account, fresh = false): Promise<string | undefined> => {
    const at = now();
    const have = kept.get(account.id);
    const ttl = account.from.kind === "paste" ? CLAUDE_ACCOUNT_KEPT_MS : READ_AGAIN_MS;
    if (
      !fresh &&
      have &&
      (at - have.at < ttl || (have.token === undefined && at - have.at < 5_000))
    ) {
      return have.token;
    }
    let token: string | undefined;
    try {
      if (account.from.kind === "paste") {
        const used = await deps.keys?.use({
          id: randomUUID(),
          reason: m.claudeAccountsUseReason({ name: account.name }),
          broker: CLAUDE_ACCOUNT_BROKER,
          input: { id: account.id },
        });
        token =
          used?.state === "completed" && typeof used.result === "string"
            ? parseSetupToken(used.result)
            : undefined;
      } else if (account.from.kind === "file") {
        token = parseSetupToken(await readText(account.from.path));
      } else {
        token = await runProgram(account.from.command);
      }
    } catch {
      token = undefined;
    }
    kept.set(account.id, { at, token });
    return token;
  };

  /** Claude's record of a refusal belongs to the token the last launch used. */
  const markedByStanding = new Set<string>();
  const noteStanding = (): void => {
    const standing = deps.standing();
    const used = lastUsed && accountById(lastUsed.id);
    if (!used || !lastUsed) return;
    if (standing.refused) {
      const mark = used.refused;
      if (mark?.digest === lastUsed.digest && mark.code === standing.said) return;
      used.refused = {
        digest: lastUsed.digest,
        ...(standing.said ? { code: standing.said } : {}),
        at: standing.since ?? now(),
      };
      markedByStanding.add(used.id);
      persist();
    } else if (
      used.refused &&
      used.refused.digest === lastUsed.digest &&
      markedByStanding.delete(used.id)
    ) {
      delete used.refused;
      persist();
    }
  };

  /** The accounts a spread picks from: readable tokens Claude has not refused. */
  const spreadPool = async (): Promise<TokenPool> => {
    const tokens = await Promise.all(
      saved.accounts.map(async (account) => {
        const token = await tokenOf(account);
        const refused = token !== undefined && account.refused?.digest === setupTokenDigest(token);
        return { account, token, refused };
      }),
    );
    return {
      tokens: tokens
        .filter((entry) => !entry.refused)
        .map((entry) => ({
          account: entry.account.id,
          file: "",
          read: async () => entry.token,
        })),
    };
  };

  const read = async (): Promise<string | undefined> => {
    if (saved.accounts.length === 0 || (onSignIn() && saved.mode === "pinned")) return undefined;
    noteStanding();
    if (saved.mode === "spread") {
      const pick = await pickPoolToken({ pool: await spreadPool() });
      if (pick) lastUsed = { id: pick.account, digest: setupTokenDigest(pick.token) };
      return pick?.token;
    }
    const account = pinnedAccount();
    if (!account) return undefined;
    const token = await tokenOf(account);
    if (token) lastUsed = { id: account.id, digest: setupTokenDigest(token) };
    return token;
  };

  const view = async (): Promise<ClaudeAccountsView> => {
    const run = await deps.runSettings?.();
    const canPaste = deps.keys?.shown() === true;
    if (run) return { mode: "pinned", rows: run, canPaste, runSettings: true };
    noteStanding();
    const picked = saved.mode === "spread" ? lastUsed?.id : pinnedAccount()?.id;
    const signInInUse = saved.accounts.length === 0 || (saved.mode === "pinned" && onSignIn());
    const rows: ClaudeAccountRow[] = [];
    for (const account of saved.accounts) {
      const token = await tokenOf(account);
      const digest = token ? setupTokenDigest(token) : undefined;
      const mark = account.refused;
      rows.push({
        id: account.id,
        name: account.name,
        ...(account.plan ? { plan: account.plan } : {}),
        source:
          account.from.kind === "paste"
            ? "setup-token"
            : account.from.kind === "file"
              ? "file"
              : "program",
        origin: "app",
        ...(account.expiresAt !== undefined ? { expiresAt: account.expiresAt } : {}),
        pinned: saved.mode === "pinned" && pinnedAccount()?.id === account.id,
        inUse: picked === account.id,
        // The mark is on this very token: a replaced one has another digest and no mark.
        ...(mark && (digest === undefined || mark.digest === digest)
          ? { refused: { ...(mark.code ? { code: mark.code } : {}), at: mark.at } }
          : {}),
        measured: false,
        ...(token === undefined ? { unreadable: true } : {}),
      });
    }
    const signIn = deps.signIn?.();
    if (signIn) {
      const standing = deps.standing();
      rows.push({
        id: CLAUDE_SIGN_IN_ACCOUNT,
        name: m.claudeAccountsSignInName(),
        ...(signIn.plan ? { plan: signIn.plan } : {}),
        source: "sign-in",
        origin: "sign-in",
        pinned: saved.mode === "pinned" && signInInUse,
        inUse: signInInUse,
        ...(signInInUse && standing.refused
          ? {
              refused: {
                ...(standing.said ? { code: standing.said } : {}),
                at: standing.since ?? now(),
              },
            }
          : {}),
        measured: true,
      });
    }
    return { mode: saved.mode, rows, canPaste, runSettings: false };
  };

  const problem = async (
    kind: ClaudeAccountProblem,
    said?: string,
  ): Promise<Extract<ClaudeAccountSaved, { ok: false }>> => ({
    ok: false,
    problem: kind,
    ...(said ? { said } : {}),
    view: await view(),
  });

  const obtain = async (
    from: ClaudeAccountSave["from"],
  ): Promise<{ token: string } | { problem: ClaudeAccountProblem }> => {
    if (from.kind === "paste") {
      const token = parseSetupToken(from.token);
      return token ? { token } : { problem: "token" };
    }
    if (from.kind === "file") {
      try {
        const token = parseSetupToken(await readText(from.path));
        return token ? { token } : { problem: "file" };
      } catch {
        return { problem: "file" };
      }
    }
    const token = await runProgram(from.command).catch(() => undefined);
    return token ? { token } : { problem: "program" };
  };

  const forget = async (account: Account): Promise<void> => {
    if (account.from.kind === "paste")
      await deps.keys?.forgetHidden(account.from.ref).catch(() => false);
  };

  const probed = async (token: string): Promise<ClaudeProbe> => {
    try {
      return await deps.probe(token);
    } catch {
      return { ok: false, kind: "unreachable" };
    }
  };

  const save = async (input: ClaudeAccountSave): Promise<ClaudeAccountSaved> => {
    if (await deps.runSettings?.()) return problem("run-settings");
    const name = input.name.trim().slice(0, CLAUDE_ACCOUNT_NAME_LENGTH);
    if (!name) return problem("name");
    const taken = saved.accounts.some(
      (account) => account.id !== input.id && account.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) return problem("name-taken");
    const existing = input.id ? accountById(input.id) : undefined;
    if (input.id && !existing) return problem("name");
    if (input.from.kind === "paste" && !deps.keys?.shown()) return problem("no-secrets");
    const got = await obtain(input.from);
    if ("problem" in got) return problem(got.problem);
    const answer = await probed(got.token);
    if (!answer.ok) {
      if (answer.kind === "unreachable") return problem("claude-unreachable");
      return answer.kind === "refused" ? problem("claude-refused", answer.said) : problem("token");
    }
    let from: Account["from"];
    if (input.from.kind === "paste") {
      const ref = await deps.keys?.keepHidden({
        ...(existing?.from.kind === "paste" ? { ref: existing.from.ref } : {}),
        label: m.claudeAccountsKeptLabel({ name }),
        value: Buffer.from(got.token, "utf8"),
        consumer: CLAUDE_ACCOUNT_CONSUMER,
      });
      if (!ref) return problem("secrets-locked");
      from = { kind: "paste", ref };
    } else if (input.from.kind === "file") {
      from = { kind: "file", path: input.from.path };
    } else {
      from = { kind: "program", command: [...input.from.command] };
    }
    const next: Account = {
      id: existing?.id ?? randomUUID(),
      name,
      ...(input.plan?.trim() ? { plan: input.plan.trim() } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      from,
      // The token is new, so any refusal of the old one ends here; the test just passed.
    };
    if (existing) {
      // A replaced token left behind in Secrets under another reference is forgotten.
      if (
        existing.from.kind === "paste" &&
        (from.kind !== "paste" || from.ref !== existing.from.ref)
      ) {
        await forget(existing);
      }
      saved.accounts = saved.accounts.map((account) =>
        account.id === existing.id ? next : account,
      );
      if (existing.refused) deps.tryAgain();
    } else {
      saved.accounts = [...saved.accounts, next];
    }
    saved.pinned ??= next.id;
    kept.delete(next.id);
    persist();
    return { ok: true, id: next.id, view: await view() };
  };

  const change = async (request: ClaudeAccountChange): Promise<ClaudeAccountChanged> => {
    if (request.kind === "mode") {
      if (!(await deps.runSettings?.()) && saved.mode !== request.mode) {
        saved.mode = request.mode;
        persist();
      }
      return { view: await view() };
    }
    if (await deps.runSettings?.()) return { view: await view() };
    if (request.id === CLAUDE_SIGN_IN_ACCOUNT) {
      if (request.kind === "pin") {
        saved.pinned = CLAUDE_SIGN_IN_ACCOUNT;
        saved.mode = "pinned";
        persist();
      } else if (request.kind === "try-again") {
        deps.tryAgain();
      }
      return { view: await view() };
    }
    const account = accountById(request.id);
    if (!account) return { view: await view() };
    if (request.kind === "pin") {
      saved.pinned = account.id;
      saved.mode = "pinned";
      persist();
    } else if (request.kind === "remove") {
      await forget(account);
      saved.accounts = saved.accounts.filter((entry) => entry.id !== account.id);
      kept.delete(account.id);
      if (saved.pinned === account.id) saved.pinned = saved.accounts[0]?.id;
      persist();
    } else if (request.kind === "try-again") {
      delete account.refused;
      deps.tryAgain();
      persist();
    } else {
      const token = await tokenOf(account, true);
      if (!token) {
        return { view: await view(), tested: { ok: false, problem: "token" } };
      }
      const answer = await probed(token);
      if (answer.ok) {
        if (account.refused) {
          delete account.refused;
          deps.tryAgain();
          persist();
        }
        return { view: await view(), tested: { ok: true } };
      }
      if (answer.kind === "unreachable") {
        return { view: await view(), tested: { ok: false, problem: "claude-unreachable" } };
      }
      if (answer.kind === "signed-out") {
        return { view: await view(), tested: { ok: false, problem: "token" } };
      }
      if (answer.kind === "refused") {
        markedByStanding.delete(account.id);
        account.refused = {
          digest: setupTokenDigest(token),
          ...(answer.said ? { code: answer.said } : {}),
          at: now(),
        };
        persist();
      }
      return {
        view: await view(),
        tested: {
          ok: false,
          problem: "claude-refused",
          ...(answer.said ? { said: answer.said } : {}),
        },
      };
    }
    return { view: await view() };
  };

  deps.keys?.registerBroker(
    brokerFor(
      () => saved,
      () => (unreadable ? undefined : refsOf(saved)),
    ),
  );
  const accounts: ClaudeAccounts = { view, save, change, read };
  registerAppSetupTokens({
    read,
    get pinned() {
      return saved.accounts.length > 0 && !(onSignIn() && saved.mode === "pinned");
    },
  });
  return accounts;
}

const refsOf = (saved: Saved): string[] =>
  saved.accounts.flatMap((account) => (account.from.kind === "paste" ? [account.from.ref] : []));

function brokerFor(current: () => Saved, named: () => readonly string[] | undefined): SecretBroker {
  return {
    id: CLAUDE_ACCOUNT_BROKER,
    signIn: true,
    keeps: { consumer: CLAUDE_ACCOUNT_CONSUMER, named },
    async prepare(input) {
      const id = input && typeof input === "object" && !Array.isArray(input) ? input.id : undefined;
      const account =
        typeof id === "string" ? current().accounts.find((a) => a.id === id) : undefined;
      if (!account || account.from.kind !== "paste") return undefined;
      return {
        facts: {
          broker: CLAUDE_ACCOUNT_BROKER,
          label: m.claudeAccountsBrokerLabel(),
          destination: "claude",
          operation: m.claudeAccountsUseOperation({ name: account.name }),
          inputDigest: sha256(canonical({ id: account.id })),
          read: true,
          result: m.claudeAccountsUseResult(),
          secrets: { token: account.from.ref },
        },
        async run(values) {
          const value = values.token;
          // i18n-exempt: never shown; the broker turns a failed run into its own outcome.
          if (!value) throw new Error("Credential unavailable.");
          return value.toString("utf8");
        },
      };
    },
  };
}

export { emptyView as emptyClaudeAccountsView };
