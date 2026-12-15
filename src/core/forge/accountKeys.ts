/**
 * A host's accounts are named by one key: the host's name for its default
 * account, whose files stay where older versions read them, and
 * `<host>/<login>` for every other account, kept under
 * `forges/<host>/accounts/<login>/` (`ForgeSignInStore`).
 */
export const ACCOUNTS_DIR = "accounts";

export function accountKey(host: string, login?: string | null): string {
  return login ? `${host}/${login.toLowerCase()}` : host;
}

export function hostOfKey(key: string): string {
  return key.split("/")[0] ?? key;
}

/** What GitHub, GitHub Enterprise and GitLab allow in a login, and safe as a folder name. */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,98}$/;
export const isAccountLogin = (login: string): boolean =>
  LOGIN.test(login) && !login.includes("..");
