// Shared with the Settings window, which names a project's fixed account by the same key
// (`project-account.md`); it imports nothing, for the record process.

/**
 * A computer's own account, keyed apart from this Mac's own account ids (a
 * device id is a UUID and an account id holds no `@`), so the cut-off
 * contract's wakes and once-names can name it beside them.
 */
export function accountKey(deviceId: string, accountId: string): string {
  return `${accountId}@${deviceId}`;
}

export function parseAccountKey(
  account: string,
): { deviceId: string; accountId: string } | undefined {
  const at = account.lastIndexOf("@");
  if (at <= 0 || at === account.length - 1) return undefined;
  return { accountId: account.slice(0, at), deviceId: account.slice(at + 1) };
}

/**
 * How the home names an account on any computer: its own by its id, one of
 * a computer that runs work by its key there (`accountKey`). Null is the home.
 */
export function accountKeyOn(deviceId: string | null, accountId: string): string {
  return deviceId === null ? accountId : accountKey(deviceId, accountId);
}

/** The computer an account named by `accountKeyOn` lives on (null for the home), and its id there. */
export function accountOnKey(key: string): { deviceId: string | null; accountId: string } {
  return parseAccountKey(key) ?? { deviceId: null, accountId: key };
}

/**
 * An account named by `accountKeyOn`, as the computer `deviceId` names it:
 * its own id there, or empty when the account lives on the home or another
 * computer, which no account of that computer's matches.
 */
export function accountOnComputer(key: string, deviceId: string): string {
  const suffix = `@${deviceId}`;
  return key.endsWith(suffix) && key.length > suffix.length ? key.slice(0, -suffix.length) : "";
}
