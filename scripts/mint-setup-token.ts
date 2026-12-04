/**
 * MINT A CLAUDE SETUP TOKEN FOR THE POOL. IT STARTS A REAL CLAUDE SIGN-IN.
 *
 *   node scripts/mint-setup-token.ts --account <name> --pool-dir <folder> [--settings <file>] [--claude <path>]
 *
 * It runs `claude setup-token` on a terminal of its own, prints the sign-in
 * address the client shows, waits for the person to finish signing in in
 * their browser (and relays a code they type here when the page shows one),
 * then keeps the token in `<folder>/<name>.token` (mode 600) and, with
 * `--settings`, names that file in the run's `claudeTokenPool`. The token is
 * never printed, never in an argument list and never in a log; the client
 * runs in a throwaway login folder, so no existing one is touched.
 * docs/agent-authentication.md is the runbook. Never run by a test or a check.
 * Exit 0 when the token is kept, 1 when it could not be minted, 2 for a bad argument.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  findPrintedToken,
  findSignInUrl,
  MintError,
  mintAccount,
  type TokenSource,
} from "./setup-token-mint.ts";

export const USAGE = `mint-setup-token: sign a Claude account in and keep its setup token for the pool

  --account <name>     the pool account the token belongs to (required)
  --pool-dir <folder>  where the token file is kept, mode 600 (required, a full path)
  --settings <file>    a run's settings file to name the token file in (optional)
  --claude <path>      the Claude client (default: INFINITARY_CLAUDE_CLI, then claude on the path)
  --timeout <seconds>  how long the person has to sign in (default 600)
  --help               this text

This STARTS a real Claude sign-in: the person finishes it in their browser.
The token is never printed.
`;

/** Variables that would sign the client in or point it somewhere before the person does. */
const AMBIENT = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * The client needs a terminal, so it runs under `script`, which gives it one;
 * the terminal is made wide so the token is never split across two lines.
 * macOS's `script` refuses a socket for its input, which is what a spawned
 * child's pipe is, so `cat` stands between: the person's words reach `script`
 * on an ordinary pipe. The client's path travels in the environment, never
 * as text in a program.
 */
function clientCommand(claude: string): { file: string; args: string[]; env: Record<string, string> } {
  const inner = 'stty cols 4000 2>/dev/null; exec "$MINT_CLAUDE" setup-token';
  const script =
    process.platform === "darwin"
      ? 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$1"'
      : 'cat | /usr/bin/script -qec "$1" /dev/null';
  return { file: "/bin/sh", args: ["-c", script, "mint", inner], env: { MINT_CLAUDE: claude } };
}

export function realSource(claude: string, timeoutMs: number): TokenSource {
  return {
    async mint({ onUrl }) {
      const login = await mkdtemp(join(tmpdir(), "setup-token-login-"));
      const { file, args, env: clientEnv } = clientCommand(claude);
      const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: login, ...clientEnv };
      for (const name of AMBIENT) delete env[name];
      let child: ChildProcess | undefined;
      try {
        return await new Promise<string>((resolve, reject) => {
          child = spawn(file, args, { env, stdio: ["pipe", "pipe", "ignore"] });
          let printed = "";
          let urlShown = false;
          const timer = setTimeout(() => reject(new MintError("timed out waiting for the sign-in")), timeoutMs);
          const relay = (text: Buffer) => child?.stdin?.write(text);
          process.stdin.on("data", relay);
          const done = () => {
            clearTimeout(timer);
            process.stdin.off("data", relay);
            process.stdin.pause();
          };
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
            reject(new MintError("could not start the Claude client"));
          });
          child.on("close", () => {
            done();
            const token = findPrintedToken(printed, true);
            if (token) resolve(token);
            else reject(new MintError("the Claude client ended without printing a token"));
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

export async function main(argv: readonly string[]): Promise<number> {
  let values: ReturnType<typeof parseArgs>["values"];
  try {
    values = parseArgs({
      args: [...argv],
      options: {
        account: { type: "string" },
        "pool-dir": { type: "string" },
        settings: { type: "string" },
        claude: { type: "string" },
        timeout: { type: "string" },
        help: { type: "boolean" },
      },
      strict: true,
    }).values;
  } catch {
    process.stderr.write(USAGE);
    return 2;
  }
  const account = values.account as string | undefined;
  const poolDir = values["pool-dir"] as string | undefined;
  if (values.help || !account || !poolDir || !poolDir.startsWith("/")) {
    process.stderr.write(USAGE);
    return values.help ? 0 : 2;
  }
  const seconds = Number(values.timeout ?? 600);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    process.stderr.write(USAGE);
    return 2;
  }
  const claude = (values.claude as string | undefined) ?? process.env.INFINITARY_CLAUDE_CLI ?? "claude";
  try {
    await mintAccount({
      account,
      poolDir,
      settingsFile: values.settings as string | undefined,
      source: realSource(claude, seconds * 1000),
      log: (line) => process.stderr.write(`${line}\n`),
    });
    return 0;
  } catch (error) {
    process.stderr.write(`mint-setup-token: ${error instanceof MintError ? error.message : "failed"}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exitCode = await main(process.argv.slice(2));
}
