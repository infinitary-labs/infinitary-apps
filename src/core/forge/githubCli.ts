import { settingFrom } from "@shared/envSettings";
import { hostEnv } from "../hostEnv";
import { keptProgramLookup } from "../userBin";
import { runGitProcess } from "../workspace/gitProcess";

/**
 * GitHub CLI's own sign-in, for a person whose organization blocks
 * third-party OAuth apps such as the app's own (`docs/forge.md`, "GitHub
 * CLI's sign-in"). GitHub lists GitHub CLI among the GitHub-owned apps a
 * person may authorize even where an organization owner restricted OAuth
 * app access, so its sign-in reaches what the app's cannot.
 *
 * The app never keeps GitHub CLI's token: it asks the program the person
 * installed (`gh auth token --hostname <host>`) each time a sign-in is
 * needed, and GitHub CLI refreshes an expiring token of its own first. The
 * app never runs GitHub CLI's sign-in, never installs it and never signs
 * it out.
 */

export const GITHUB_CLI_NAME = "gh";

/** GitHub CLI answers from its config or the Keychain at once; a hung one is given this long. */
export const GITHUB_CLI_TIMEOUT_MS = 10_000;

/** GitHub CLI's answer is reused this long, so a burst of requests asks it once. */
export const GITHUB_CLI_KEPT_MS = 60_000;

/**
 * What GitHub CLI answered for a host: its token; that it holds no sign-in
 * for the host (`none`); that the program is gone (`missing`); or that it
 * could not be asked (`failed`). The reason never carries the token.
 */
export type GitHubCliToken =
  | { token: string }
  | { problem: "none" | "missing" | "failed"; reason: string };

/** How the sign-in service reaches GitHub CLI; tests hand in a scripted one. */
export type GitHubCli = {
  find: () => string | undefined;
  token: (program: string, host: string) => Promise<GitHubCliToken>;
  /** Hears `find`'s answer change without a call to it, as when GitHub CLI is installed while the app runs. */
  onFound?: (listener: () => void) => void;
};

/** A path the git helper can read back from the one-line sign-in file with a line tool. */
export function isGitHubCliPath(path: string): boolean {
  return path.startsWith("/") && !/["\\\n\r]/.test(path);
}

/** A token GitHub CLI prints: one line of letters, digits and underscores, as GitHub issues them. */
const TOKEN = /^[A-Za-z0-9_]{1,1024}$/;

export async function readGitHubCliToken(
  program: string,
  host: string,
  env: NodeJS.ProcessEnv = hostEnv(),
): Promise<GitHubCliToken> {
  let printed: string;
  try {
    printed = await runGitProcess(program, ["auth", "token", "--hostname", host], {
      env,
      maxBuffer: 1024 * 1024,
      timeoutMs: GITHUB_CLI_TIMEOUT_MS,
      // What it started may be asking the person, as for a Keychain item on a
      // Mac: that question stays open for them.
      stopAlone: true,
    });
  } catch (error) {
    const { code, killed, stderr } = error as NodeJS.ErrnoException & {
      killed?: boolean;
      stderr?: string;
    };
    if (code === "ENOENT" || code === "EACCES")
      return { problem: "missing", reason: `GitHub CLI was not found at ${program}` };
    if (killed) return { problem: "failed", reason: "GitHub CLI did not answer in time" };
    if (/no oauth token|not logged in/i.test(String(stderr)))
      return { problem: "none", reason: `GitHub CLI holds no sign-in for ${host}` };
    return { problem: "failed", reason: `GitHub CLI exited with ${String(code)}` };
  }
  const token = printed.trim();
  return TOKEN.test(token)
    ? { token }
    : { problem: "none", reason: `GitHub CLI holds no sign-in for ${host}` };
}

/**
 * The person's own GitHub CLI, found on the search path the app captured.
 * `INFINITARY_GITHUB_CLI` stands in for it in dev and e2e only, gated like
 * the GitHub endpoint overrides: a program's path, or `none` for no GitHub
 * CLI at all, so no test finds the one installed on the computer it runs on.
 */
export function githubCliFor(options: { packaged: boolean; env?: NodeJS.ProcessEnv }): GitHubCli {
  const override = options.packaged
    ? undefined
    : settingFrom(options.env ?? process.env, "GITHUB_CLI")?.trim();
  const listeners = new Set<() => void>();
  const lookup = keptProgramLookup(GITHUB_CLI_NAME, {
    changed: () => {
      for (const listener of listeners) listener();
    },
  });
  return {
    find: () => {
      const found =
        override !== undefined
          ? override === "none" || override === ""
            ? undefined
            : override
          : lookup(hostEnv());
      return found && isGitHubCliPath(found) ? found : undefined;
    },
    token: (program, host) => readGitHubCliToken(program, host),
    onFound: (listener) => listeners.add(listener),
  };
}
