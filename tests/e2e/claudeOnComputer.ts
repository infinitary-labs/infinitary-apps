import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeAuthBackendOptions } from "../../src/core/claude/claudeAuth";
import { keychainServiceFor } from "../../src/core/claude/claudeQuota";
import type { HostKeychain, HostKeychainQuery } from "../../src/core/host";
import { scratchDir } from "../helpers/scratchDirs";

/** The code Claude's page shows, pasted back here. */
export const CLAUDE_CODE = "e2e-claude-code#state-7731";
const CLAUDE_CODE_PAGE =
  "https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s7731";

/** The access in the Claude login Claude Code keeps on the computer. */
export const COMPUTER_CLAUDE = "e2e-claude-access-7731";

/**
 * The computer's saved passwords, where Claude Code keeps its login: a read
 * macOS would not ask about gets that login, and one macOS would have to ask
 * about is refused, as macOS refuses it. Every query is written down. They
 * hold the login while `holds` says so: from the start, or once Claude Code
 * there has signed in and kept it.
 */
export function savedPasswords(allows: boolean, holds: (service: string) => boolean = () => true) {
  const queries: HostKeychainQuery[] = [];
  const login = JSON.stringify({
    claudeAiOauth: {
      accessToken: COMPUTER_CLAUDE,
      expiresAt: Date.now() + 3_600_000,
      refreshTokenExpiresAt: Date.now() + 30 * 86_400_000,
    },
  });
  const keychain: HostKeychain = {
    findGenericPassword: async (query) => {
      queries.push(query);
      if (!holds(query.service)) return { kind: "absent" };
      return { kind: "found", modifiedAt: "20261004120000Z", locked: false };
    },
    readGenericPassword: async (query) => {
      queries.push(query);
      if (!holds(query.service)) return { kind: "absent" };
      return allows
        ? { kind: "value", value: login }
        : { kind: "failed", code: -25308, message: "User interaction is not allowed." };
    },
  };
  return { keychain, queries };
}

/**
 * Claude's client on the computer, as a script that prints what Claude Code
 * 2.1.288 prints with no terminal and waits for the code on stdin. Its store
 * is read as in production: who the login is beside it in its folder, and the
 * login itself in the saved passwords a test stands in, never a login file.
 * Each folder keeps its own login: the terminal's (`terminal`), signed in or
 * not from the start, and each account's own folder a sign-in made.
 */
export function scriptedClaude(terminalSignedIn = false, organization?: string) {
  const seen = { browser: [] as unknown[], pasted: [] as unknown[], logouts: [] as string[] };
  // Nested, so each account's own folder beside it stays in this scratch folder.
  const terminal = join(scratchDir("infinitary-e2e-computer-claude-"), "terminal");
  mkdirSync(terminal, { mode: 0o700 });
  const signedIn = new Set<string>(terminalSignedIn ? [terminal] : []);
  const who = (folder: string) =>
    writeFileSync(
      join(folder, ".config.json"),
      // As Claude Code keeps it: which account the login is, never the login itself.
      JSON.stringify({
        oauthAccount: {
          emailAddress: "builder@example.com",
          accountUuid: "e2e-builder-account",
          ...(organization ? { organizationName: organization } : {}),
        },
      }),
    );
  who(terminal);
  const options: ClaudeAuthBackendOptions = {
    available: () => true,
    configDir: () => terminal,
    run: async (args, folder, run) => {
      if (args[0] === "auth" && args[1] === "login") {
        seen.browser.push(run?.env?.BROWSER);
        run?.onStdout?.(`If the browser didn't open, visit: ${CLAUDE_CODE_PAGE}\n`);
        run?.onStdout?.("Paste code here if prompted > ");
        const code = await run?.paste;
        seen.pasted.push(code);
        if (code !== CLAUDE_CODE) return { code: 1, stdout: "", stderr: "" };
        signedIn.add(folder);
        who(folder);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "auth" && args[1] === "logout") {
        seen.logouts.push(folder === terminal ? "terminal" : "own folder");
        signedIn.delete(folder);
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ loggedIn: signedIn.has(folder) }), stderr: "" };
    },
  };
  return {
    options,
    seen,
    /** Whether the terminal's own login is still signed in. */
    terminalSignedIn: () => signedIn.has(terminal),
    /** How many accounts' own folders hold a login now. */
    ownLogins: () => [...signedIn].filter((folder) => folder !== terminal).length,
    /** Whether the saved passwords hold the login of the folder this item names. */
    holds: (service: string) =>
      [...signedIn].some((folder) => keychainServiceFor(folder) === service),
  };
}
