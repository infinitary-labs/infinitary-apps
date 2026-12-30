import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { readLocalClaudeBinding, readOwnFolder } from "../claude/claudeAuth";

/**
 * The Claude Code folders this computer's Claude accounts sign in into
 * (docs/helper.md, "Its own sign-ins"), read from each account's record in
 * its vault directory under `dataDir`. A session opens before the accounts
 * load, so these read the records on disk, not the vault. An account with
 * no folder of its own, or no account at all, runs on the terminal's login.
 */
export function claudeFoldersHere(dataDir: string, terminal: () => string) {
  const accountsDir = join(dataDir, "accounts", CLAUDE_PROVIDER_ID);
  const accountDir = (accountId: string) =>
    // An id that is not one name would read a record outside the vault.
    accountId && basename(accountId) === accountId && !accountId.startsWith(".")
      ? join(accountsDir, accountId)
      : undefined;
  const folderOf = (accountId: string): string => {
    const dir = accountDir(accountId);
    return (dir ? readOwnFolder(dir) : undefined) ?? terminal();
  };
  const bindingOf = (accountId: string) => {
    const dir = accountDir(accountId);
    return dir ? readLocalClaudeBinding(dir) : undefined;
  };
  const all = (): string[] => {
    let ids: string[] = [];
    try {
      ids = readdirSync(accountsDir);
    } catch {
      // No Claude account here yet.
    }
    return [...new Set([terminal(), ...ids.map(folderOf)])];
  };
  return { folderOf, bindingOf, all };
}
