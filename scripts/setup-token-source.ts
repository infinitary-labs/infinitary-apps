/**
 * The source that drives the real `claude setup-token` for a mint
 * (docs/agent-authentication.md). Two callers use it: the script
 * `scripts/mint-setup-token.ts`, where a person types a code at their
 * terminal, and the app's Settings, where the code is typed in the window
 * (`src/core/claude/claudeTokenMint.ts`). A test never calls `realSource`:
 * it hands `mintAccount` a fake source.
 *
 * Nothing here logs. The token goes from what the client printed to the
 * caller's `resolve`, never into an argument list, a message or a file.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findPrintedToken, findSignInUrl, MintError, type TokenSource } from "./setup-token-mint.ts";

/** Variables that would sign the client in or point it somewhere before the person does. */
const AMBIENT = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

/**
 * Where the words the person types for the client come from (the code the
 * sign-in page shows when it shows one). `subscribe` starts listening and
 * returns what stops it.
 */
export type MintInput = { subscribe(listener: (text: Buffer | string) => void): () => void };

/** The terminal's own input: what a person types at the script's prompt. */
export const terminalInput: MintInput = {
  subscribe(listener) {
    process.stdin.on("data", listener);
    return () => {
      process.stdin.off("data", listener);
      process.stdin.pause();
    };
  },
};

/**
 * The client needs a terminal, so it runs under `script`, which gives it one;
 * the terminal is made wide so the token is never split across two lines.
 * macOS's `script` refuses a socket for its input, which is what a spawned
 * child's pipe is, so `cat` stands between: the person's words reach `script`
 * on an ordinary pipe. The client's path travels in the environment, never
 * as text in a program.
 */
function clientCommand(claude: string): {
  file: string;
  args: string[];
  env: Record<string, string>;
} {
  const inner = 'stty cols 4000 2>/dev/null; exec "$MINT_CLAUDE" setup-token';
  const script =
    process.platform === "darwin"
      ? 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$1"'
      : 'cat | /usr/bin/script -qec "$1" /dev/null';
  return { file: "/bin/sh", args: ["-c", script, "mint", inner], env: { MINT_CLAUDE: claude } };
}

export type RealSourceOptions = {
  /** The environment the client starts from; a script's is the process's, the app's is `hostEnv()`. */
  env?: NodeJS.ProcessEnv;
  input?: MintInput;
  /** Ends the sign-in at once: the client is stopped and the mint fails. */
  signal?: AbortSignal;
};

export function realSource(
  claude: string,
  timeoutMs: number,
  options: RealSourceOptions = {},
): TokenSource {
  return {
    async mint({ onUrl }) {
      const login = await mkdtemp(join(tmpdir(), "setup-token-login-"));
      const { file, args, env: clientEnv } = clientCommand(claude);
      const env: NodeJS.ProcessEnv = {
        ...(options.env ?? process.env),
        CLAUDE_CONFIG_DIR: login,
        ...clientEnv,
      };
      for (const name of AMBIENT) delete env[name];
      let child: ChildProcess | undefined;
      try {
        return await new Promise<string>((resolve, reject) => {
          child = spawn(file, args, { env, stdio: ["pipe", "pipe", "ignore"] });
          let printed = "";
          let urlShown = false;
          const timer = setTimeout(
            () => reject(new MintError("timed out waiting for the sign-in", "timeout")),
            timeoutMs,
          );
          const stop = (options.input ?? terminalInput).subscribe((text) =>
            child?.stdin?.write(text),
          );
          const done = () => {
            clearTimeout(timer);
            stop();
          };
          options.signal?.addEventListener(
            "abort",
            () => {
              done();
              reject(new MintError("the sign-in was cancelled"));
            },
            { once: true },
          );
          child.stdout?.on("data", (chunk: Buffer) => {
            printed += chunk.toString("utf8");
            if (!urlShown) {
              const url = findSignInUrl(printed);
              if (url) {
                urlShown = true;
                onUrl(url);
              }
            }
            const token = findPrintedToken(printed);
            if (token) {
              done();
              resolve(token);
            }
          });
          child.on("error", () => {
            done();
            reject(new MintError("could not start the Claude client", "client"));
          });
          child.on("close", () => {
            done();
            const token = findPrintedToken(printed, true);
            if (token) resolve(token);
            else {
              reject(new MintError("the Claude client ended without printing a token", "ended"));
            }
          });
        });
      } finally {
        child?.stdin?.end();
        child?.kill("SIGTERM");
        await rm(login, { recursive: true, force: true });
      }
    },
  };
}
