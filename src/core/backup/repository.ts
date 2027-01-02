import * as m from "@shared/i18n/messages.generated";

/** A refusal whose words are for the person: the backup stops and its view says why. */
export class BackupRefusal extends Error {
  constructor(
    message: string,
    /** Set when the answer is a question: the person confirms and asks again. */
    readonly asks?: "public" | "grants",
    /** For a restore question: what it described, which the yes sends back as `confirmed`. */
    readonly token?: string,
  ) {
    super(message);
    this.name = "BackupRefusal";
  }
}

/** A failure that lifts by itself, such as the app being signed out: the backup keeps its reason in view and tries again. */
export class BackupWaiting extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupWaiting";
  }
}

export type ResolvedRepository = {
  /** What git pushes to and fetches from. */
  address: string;
  /** GitHub's numeric id, or the address for a repository GitHub does not name. */
  id: string;
  /** What the backup's view shows. */
  name: string;
  /** Null for an address GitHub does not answer for. */
  private: boolean | null;
  /** Whether the signed-in account can push, for a repository GitHub answers for. */
  canPush?: boolean;
};

const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
/** Every way GitHub writes a repository's address: web, ssh, scp-style. */
const GITHUB_ADDRESS =
  /^(?:(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?(?:www\.)?github\.com(?::\d+)?\/|[\w.-]+@github\.com:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i;
const GITHUB_HOST =
  /^(?:(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?|[\w.-]+@)(?:www\.)?github\.com(?::|\/|$)/i;

/** `owner/name` of a GitHub repository, from that or any address GitHub gives it; undefined for any other text. */
export function githubName(value: string): string | undefined {
  const text = value.trim();
  const named = GITHUB_ADDRESS.exec(text)?.[1] ?? text;
  return GITHUB_NAME.test(named) ? named : undefined;
}

/** Refuses a web address with any sign-in in it, a token alone included, and another address with a password: a token goes through the app's own sign-in, never into a saved address. */
export function refusePassword(value: string): void {
  const text = value.trim();
  if (/^[a-z]+:\/\/[^/@\s]*:[^/@\s]*@/i.test(text) || /^https?:\/\/[^/\s]*@/i.test(text))
    throw new BackupRefusal(m.backupPassword());
}

/**
 * An address git can push to that is not on GitHub: a web or ssh address or a
 * folder on this computer. Anything else, including git's `ext::` transport
 * that runs a command, an address with a password in it and a GitHub address
 * that names no repository, is refused.
 */
export function plainAddress(value: string): string | undefined {
  const text = value.trim();
  refusePassword(text);
  if (text === "" || text.startsWith("-") || /[\s\0]/.test(text)) return undefined;
  if (GITHUB_HOST.test(text)) return undefined;
  if (/^(?:https?|ssh):\/\/[^/]+\/.+/i.test(text)) return text;
  if (/^[\w.-]+@[\w.-]+:[^\s]+$/.test(text)) return text;
  if (isFolder(text)) return text;
  return undefined;
}

/** Whether a plain address is a folder on this computer, whose privacy is the computer's own. */
export function isFolder(address: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/])/.test(address);
}
