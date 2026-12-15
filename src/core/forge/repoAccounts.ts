import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isAccountLogin } from "./accountKeys";

/**
 * Which of a host's accounts acts as each repository: one line of
 * `owner/name<TAB>login` per repository, lower case, in
 * `forges/<host>/repo-accounts`. It holds no secret. Two readers: the app
 * (`ForgeSignIns` users) and the git helper (`resources/git-askpass`),
 * which reads the repository's path out of git's prompt and answers with
 * that account's sign-in, else the default's. The app is the one writer. A
 * repository with no line acts as the account named like its owner, else
 * as the host's default account (`get`).
 */
const NAME = /^[A-Za-z0-9._~/-]+$/;
export const REPO_ACCOUNTS_FILE = "repo-accounts";

export const repoKey = (owner: string, name: string): string | undefined => {
  const key = `${owner}/${name}`.replace(/\.git$/i, "").toLowerCase();
  return NAME.test(key) && !key.includes("..") ? key : undefined;
};

export class RepoAccounts {
  constructor(private readonly store: { dirFor(host: string): string }) {}

  private file(host: string): string {
    return join(this.store.dirFor(host), REPO_ACCOUNTS_FILE);
  }

  read(host: string): Map<string, string> {
    const entries = new Map<string, string>();
    let text: string;
    try {
      text = readFileSync(this.file(host), "utf8");
    } catch {
      return entries;
    }
    for (const line of text.split("\n")) {
      const [key, login] = line.split("\t");
      if (key && login && isAccountLogin(login) && NAME.test(key)) entries.set(key, login);
    }
    return entries;
  }

  /**
   * The account acting for a repository: its saved line, else the other
   * account named like its owner (a fork's remote has no line), else none,
   * which is the host's default. `resources/git-askpass` follows the same order.
   */
  get(host: string, owner: string, name: string): string | undefined {
    const saved = this.saved(host, owner, name);
    if (saved) return saved;
    if (!repoKey(owner, name)) return undefined;
    const own = owner.toLowerCase();
    return isAccountLogin(own) &&
      existsSync(join(this.store.dirFor(host), "accounts", own, "sign-in.json"))
      ? own
      : undefined;
  }

  /** The account a repository's own line names, none for a repository that acts by the fallbacks in `get`. */
  saved(host: string, owner: string, name: string): string | undefined {
    const key = repoKey(owner, name);
    return key ? this.read(host).get(key) : undefined;
  }

  /** Save a repository's account, or forget it with null. */
  set(host: string, owner: string, name: string, login: string | null): void {
    const key = repoKey(owner, name);
    if (!key) throw new Error(`not a repository: ${owner}/${name}`);
    const entries = this.read(host);
    if (login === null) entries.delete(key);
    else if (isAccountLogin(login)) entries.set(key, login.toLowerCase());
    else throw new Error(`not an account: ${login}`);
    const file = this.file(host);
    if (entries.size === 0) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(this.store.dirFor(host), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    const text = [...entries].map(([k, l]) => `${k}\t${l}`).join("\n");
    writeFileSync(temp, `${text}\n`, { mode: 0o600 });
    renameSync(temp, file);
    if (existsSync(file)) chmodSync(file, 0o600);
  }
}
