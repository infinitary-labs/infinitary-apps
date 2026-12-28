import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccountBackend } from "../accounts/accountBackend";
import type { AccountRecord } from "./accountRecord";

/**
 * Claude accounts removed here, kept so the same login signing in again takes
 * back its account id and settings: everything that names an account names that
 * id (docs/claude-client.md, "Each Claude account's own folder"). Their own
 * file, so no account lookup ever reads one as connected.
 */
const SIGNED_OUT_FILE = "claude-signed-out.json";

export type SignedOutClaudeAccount = {
  /** The login that revives it: `CredentialStamp.login`, its account and organization. */
  login: string;
  settings: Pick<
    AccountRecord,
    "id" | "createdAt" | "enabled" | "useOn" | "keepGoingOnCredits" | "allowanceReader"
  >;
  /** It held the "prefer for crew work" pin, and no pin was chosen since. */
  pinned?: boolean;
  /** It was the first mate's account, and none was chosen for the first mate since. */
  firstMate?: boolean;
};

/** A remembered choice that ends once the person chooses again. */
type Choice = "pinned" | "firstMate";

export class SignedOutClaudeAccounts {
  private readonly path: string;
  private accounts: SignedOutClaudeAccount[] = [];
  /** The file is read once, ahead of the first change. */
  readonly loaded: Promise<void>;
  /** The last change asked for: each one writes the whole file, so they run in turn. */
  private last: Promise<void>;

  constructor(accountsDir: string) {
    this.path = join(accountsDir, SIGNED_OUT_FILE);
    this.loaded = this.read().then((accounts) => {
      this.accounts = accounts;
    });
    this.last = this.loaded;
  }

  /** Whether this login may bring a removed account back (`revive`), once `loaded`. */
  holds(login: string): boolean {
    return this.accounts.some((entry) => entry.login === login);
  }

  /** Resolves once every change asked for so far has been tried. */
  settled(): Promise<void> {
    return this.last;
  }

  /**
   * Keeps a removed account's id and settings, never what was observed about
   * its sign-in, such as a cut-off, then runs `remove` in the same turn. One
   * login keeps only the account removed last. `held` is read when the turn
   * comes, so a setting changed while the removal waited is kept.
   */
  keep(
    login: string,
    held: () => { row?: AccountRecord; pinned: boolean; firstMate?: boolean },
    remove: () => void,
  ): Promise<void> {
    return this.inTurn(async () => {
      const { row, pinned, firstMate } = held();
      if (row) {
        const entry: SignedOutClaudeAccount = {
          login,
          settings: {
            id: row.id,
            createdAt: row.createdAt,
            enabled: row.enabled,
            ...(row.useOn ? { useOn: [...row.useOn] } : {}),
            ...(row.keepGoingOnCredits ? { keepGoingOnCredits: true } : {}),
            ...(row.allowanceReader ? { allowanceReader: row.allowanceReader } : {}),
          },
          ...(pinned ? { pinned: true } : {}),
          ...(firstMate ? { firstMate: true } : {}),
        };
        const others = this.accounts.filter(
          (other) => other.login !== login && other.settings.id !== row.id,
        );
        this.accounts = [...others, entry];
        await this.write(this.accounts);
      }
      remove();
    });
  }

  /**
   * Saves a fresh sign-in as the removed account its login brings back, unless
   * that id is connected. Its vault folder takes the kept id; the Claude folder
   * holding the login stays where it is, since the record in the vault folder
   * names it by its full path. Undefined, with nothing changed, when no account
   * was kept or the vault folder cannot be moved: the sign-in is then an
   * ordinary new account.
   */
  revive(
    login: string,
    fresh: AccountRecord,
    vault: {
      registry: { accounts: AccountRecord[]; pins: Record<string, string> };
      /** What was read about each account, by id. */
      seen: Map<string, unknown>[];
      backend: AccountBackend;
      moveStore: (fromId: string, toId: string) => Promise<void>;
      save: () => void;
    },
  ): Promise<(AccountRecord & { wasFirstMate?: boolean }) | undefined> {
    return this.inTurn(async () => {
      const kept = this.accounts.find(
        (entry) =>
          entry.login === login &&
          !vault.registry.accounts.some((account) => account.id === entry.settings.id),
      );
      if (!kept) return undefined;
      const record: AccountRecord = { ...fresh, ...kept.settings };
      vault.backend.forget?.(fresh.id);
      try {
        await vault.moveStore(fresh.id, record.id);
      } catch (error) {
        console.warn(`[claude] could not bring a disconnected account back: ${String(error)}`);
        return undefined;
      }
      for (const map of vault.seen) moveKey(map, fresh.id, record.id);
      vault.registry.accounts.push(record);
      if (kept.pinned) vault.registry.pins[record.providerId] ??= record.id;
      vault.save();
      const others = this.accounts.filter((entry) => entry !== kept);
      await this.write(others);
      // Dropped only now, so a choice made during the write still ends this one's.
      this.accounts = others;
      return { ...record, ...(kept.firstMate ? { wasFirstMate: true } : {}) };
    });
  }

  /**
   * Ends one remembered choice on every kept account: the person has chosen
   * again since. At once, for a return already under way, and again in turn,
   * for a removal still being saved.
   */
  forgetChoice(choice: Choice): void {
    const end = () => {
      const held = this.accounts.filter((entry) => entry[choice]);
      for (const entry of held) delete entry[choice];
      return held.length > 0;
    };
    const ended = end();
    void this.inTurn(async () => {
      if (end() || ended) await this.write(this.accounts);
    });
  }

  private inTurn<T>(change: () => Promise<T>): Promise<T> {
    const done = this.last.then(change);
    this.last = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }

  private async read(): Promise<SignedOutClaudeAccount[]> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as { accounts?: unknown };
      if (!Array.isArray(raw?.accounts)) return [];
      return (raw.accounts as SignedOutClaudeAccount[]).filter(
        (entry) => typeof entry?.login === "string" && typeof entry.settings?.id === "string",
      );
    } catch {
      // Missing or unreadable: the next sign-in is a new account.
      return [];
    }
  }

  /**
   * Never throws: every write rides on an account change that is already under
   * way or saved, and a memory that cannot be kept must not stop it halfway.
   */
  private async write(accounts: SignedOutClaudeAccount[]): Promise<void> {
    try {
      await writeFile(this.path, `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`, {
        mode: 0o600,
      });
      // The mode above applies only to a file it creates.
      await chmod(this.path, 0o600);
    } catch (error) {
      console.warn(`[claude] could not save the disconnected accounts: ${String(error)}`);
    }
  }
}

function moveKey<V>(map: Map<string, V>, from: string, to: string): void {
  const value = map.get(from);
  map.delete(from);
  if (value === undefined) map.delete(to);
  else map.set(to, value);
}
