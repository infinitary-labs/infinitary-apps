/**
 * The words for a code host's sign-in that is on file while the computer's
 * own secret store will not open it now (docs/forge.md, "A kept sign-in that
 * will not open"). Git's refusal, the app's own requests and what the first
 * mate and a crewmate are told all open with this one sentence, which names
 * the computer, and `plainProblem` reads it back. Unlocking that store comes
 * before a new sign-in: the sign-in is not what is missing.
 */

// i18n-exempt: printed by git in a crewmate's shell and in the crew's own tool answers, in English
const UNOPENED = "Infinitary cannot open its kept sign-in to ";

// i18n-exempt: printed by git in a crewmate's shell and in the crew's own tool answers, in English
const UNLOCK_AT_HOME =
  "Unlock it before signing in again: in Infinitary's Settings, under Secrets, press Unlock or check again.";

// i18n-exempt: printed by git in a crewmate's shell and in the crew's own tool answers, in English
const UNLOCK_AT_WORK =
  "Unlock that computer's own secret store, such as its Keychain or keyring, before signing in to it again.";

/** What cannot be opened and on which computer, with no period: a caller may say what it stopped. */
export function unopenedSignInFact(name: string, host: string, computer: string): string {
  // i18n-exempt: printed by git in a crewmate's shell and in the crew's own tool answers, in English
  return `${UNOPENED}${name === host ? host : `${name} (${host})`} on ${computer} now`;
}

/** What brings it back: the first mate's computer has Secrets in Settings, one that only runs work does not. */
export function unlockSignIn(at: "home" | "work" = "home"): string {
  return at === "home" ? UNLOCK_AT_HOME : UNLOCK_AT_WORK;
}

/** The fact and what brings it back, for a refusal that says nothing else. */
export function unopenedSignInText(
  name: string,
  host: string,
  computer: string,
  at: "home" | "work" = "home",
): string {
  return `${unopenedSignInFact(name, host, computer)}. ${unlockSignIn(at)}`;
}

/** Whether a line opens with that fact, also behind the `remote:` git puts before a host's words. */
export function opensUnopenedSignIn(line: string): boolean {
  return line.replace(/^remote:\s*/, "").startsWith(UNOPENED);
}

/** The computer a failure's words name for such a sign-in, and which unlock they point to. */
export function unopenedSignInIn(
  words: string,
): { computer: string; at: "home" | "work" } | undefined {
  const start = words.indexOf(UNOPENED);
  if (start < 0) return undefined;
  const said = words.slice(start + UNOPENED.length);
  const computer = /^\S+(?: \S+)*? on (.+?) now\b/.exec(said)?.[1];
  if (!computer) return undefined;
  return { computer, at: said.includes(UNLOCK_AT_WORK) ? "work" : "home" };
}
