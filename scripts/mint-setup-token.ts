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

import { parseArgs } from "node:util";
import { MintError, mintAccount } from "./setup-token-mint.ts";
import { realSource } from "./setup-token-source.ts";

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
