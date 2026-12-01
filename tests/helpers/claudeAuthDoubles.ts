import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthNotice, AuthPromptView } from "@shared/providers";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import type { RunClaude } from "../../src/core/claude/claudeCli";
import type { ClaudeStoreRead } from "../../src/core/claude/claudeQuota";
import type { AuthInteractionBridge } from "../../src/core/pi/piAuth";
import { scratchDir } from "./scratchDirs";

/**
 * The backend runs against a fake client that behaves like the real one:
 * `auth login` writes a credential marker into the default config directory
 * it is pointed at (CD-1=B: the machine login, never a vault account dir),
 * and `auth status --json` reports on that directory. Logout is unbind-only
 * and must not spawn `claude auth logout`.
 */

export type FakeClient = {
  run: RunClaude;
  calls: { args: string[]; configDir: string }[];
  failLogin?: boolean;
};

/**
 * The store as the backend reads it when the client cannot answer: the same
 * marker the fake client writes, classified the way the real store is (a
 * present credential is live; nothing there is a sign-out). The marker's
 * words stand for the credential, so a new login reads as a new one.
 */
export const fakeStore = async (configDir: string): Promise<ClaudeStoreRead> => {
  const marker = join(configDir, "credential");
  const written = existsSync(marker) ? readFileSync(marker, "utf8") : "";
  return written.length > 0
    ? {
        state: "present" as const,
        auth: {
          accessToken: written,
          ...(existsSync(join(configDir, "plan"))
            ? { subscriptionType: readFileSync(join(configDir, "plan"), "utf8") }
            : {}),
        },
        identity: existsSync(join(configDir, "identity-email"))
          ? { label: readFileSync(join(configDir, "identity-email"), "utf8") }
          : {},
      }
    : { state: "absent" };
};

/** A client that cannot be run at all - the packaged-build failure shape. */
export const unspawnableClient: RunClaude = () =>
  Promise.reject(new Error("spawn ENOTDIR /app.asar/node_modules/.../claude"));

export function fakeClient(
  options: { identity?: { email: string; plan: string } } = {},
): FakeClient {
  const client: FakeClient = {
    calls: [],
    run: async (args, configDir, runOptions) => {
      client.calls.push({ args, configDir });
      const marker = join(configDir, "credential");
      if (args[0] === "auth" && args[1] === "login") {
        runOptions?.onStdout?.("Opening browser to sign in...\n");
        runOptions?.onStdout?.(
          "If it didn't open, visit: https://claude.com/cai/oauth/authorize?x=1\n",
        );
        if (client.failLogin) {
          return { code: 1, stdout: "", stderr: "Your organization has SSO enforced." };
        }
        // Every login the client makes is a new credential.
        writeFileSync(marker, `opaque-credential-written-by-the-client-${client.calls.length}`);
        if (options.identity) {
          writeFileSync(join(configDir, "identity-email"), options.identity.email);
          writeFileSync(join(configDir, "plan"), options.identity.plan);
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "auth" && args[1] === "logout") {
        if (existsSync(marker)) writeFileSync(marker, "");
        return { code: 0, stdout: "", stderr: "" };
      }
      const loggedIn = existsSync(marker) && readFileSync(marker, "utf8").length > 0;
      return {
        code: loggedIn ? 0 : 1,
        stdout: JSON.stringify({
          loggedIn,
          authMethod: loggedIn ? "claude.ai" : "none",
          ...(loggedIn && options.identity
            ? { email: options.identity.email, subscriptionType: options.identity.plan }
            : {}),
        }),
        stderr: "",
      };
    },
  };
  return client;
}

/** The vault's reference to the one Claude account over the machine store. */
export function accountRef(store: string) {
  return { providerId: CLAUDE_PROVIDER_ID, accountId: "acct_1", dir: store };
}

export function bridge(): AuthInteractionBridge & {
  notices: AuthNotice[];
  prompts: AuthPromptView[];
} {
  const notices: AuthNotice[] = [];
  const prompts: AuthPromptView[] = [];
  return {
    notices,
    prompts,
    prompt: async (prompt) => {
      prompts.push(prompt);
      return "answer";
    },
    notify: (notice) => notices.push(notice),
    openExternal: async () => {},
  };
}

export function accountDir(name: string): string {
  return scratchDir(`infinitary-claude-${name}-`);
}
