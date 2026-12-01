/**
 * THE LAUNCH-SHAPE CANARY. IT USES YOUR REAL CLAUDE LOGIN.
 *
 *   node scripts/canary-claude-shape.ts --use-my-real-claude-login [--model <id>]
 *
 * It sends ONE real request, "say ok", through the app's own Claude seat
 * session on this computer's default Claude login - the request is billed to
 * that subscription - and prints the status, the typed error and the request
 * id the provider answered with. Compare it with `claude -p "say ok"` on the
 * same login: if the plain client is answered and this is refused, the
 * provider is gating on the shape of Infinitary's request, and the printed
 * request id is what to quote to Anthropic.
 *
 * It never runs on its own: no `package.json` script, check, test or
 * workflow starts it, and without the flag it does nothing. Quit the app
 * first; point `INFINITARY_CLAUDE_CLI` at a logging wrapper to see the
 * request. The client keeps its own transcript of the one turn in
 * `~/.claude/projects`, as it does for any session. Exit 0 when the turn
 * ended clean, 1 when the provider failed it, 2 for a bad argument.
 */

import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Canary from "./claude-shape-canary.ts";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

/** What the command needs of the canary module; a test stands in for it. */
export type CanaryModule = Pick<typeof Canary, "runCanary" | "describeCanary">;

export const REAL_LOGIN_FLAG = "--use-my-real-claude-login";

export const USAGE = `canary-claude-shape: send one real request the way Infinitary does

  ${REAL_LOGIN_FLAG}    required: this USES YOUR REAL CLAUDE LOGIN and bills one request to it
  --model <id>                  the model to ask (default claude-haiku-5-5)
  --help                        this text

Without the flag nothing runs. It is never started by a test, a check or a workflow.
`;

export type MainDeps = {
  load: () => Promise<{ module: CanaryModule; close?: () => Promise<void> }>;
  print?: (line: string) => void;
};

export async function loadThroughVite(): ReturnType<MainDeps["load"]> {
  const runner = await openModuleRunner();
  try {
    const module = await runner.import<CanaryModule>(
      join(REPO_ROOT, "scripts", "claude-shape-canary.ts"),
    );
    return { module, close: runner.close };
  } catch (caught) {
    await runner.close();
    throw caught;
  }
}

export async function main(
  argv: string[],
  deps: MainDeps = { load: loadThroughVite },
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  if (argv.includes("--help") || argv.includes("-h")) {
    print(USAGE);
    return 0;
  }
  let model: string | undefined;
  let consented = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === REAL_LOGIN_FLAG) consented = true;
    else if (arg === "--model") {
      model = argv[index + 1];
      if (model === undefined) {
        console.error("--model needs a value");
        return 2;
      }
      index += 1;
    } else {
      console.error(`unknown argument: ${arg}`);
      console.error(USAGE);
      return 2;
    }
  }
  if (!consented) {
    console.error(`This sends a real request on your real Claude login. Add ${REAL_LOGIN_FLAG} to go on.`);
    console.error(USAGE);
    return 2;
  }
  print("CANARY: using your REAL Claude login for one request (docs/claude-client.md, 'The launch-shape canary')");
  const { module, close } = await deps.load();
  try {
    const report = await module.runCanary(model ? { model } : {});
    print(module.describeCanary(report));
    return report.outcome === "clean" ? 0 : 1;
  } finally {
    await close?.();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
      setTimeout(() => process.exit(code), 100).unref();
    },
    (caught: unknown) => {
      console.error(caught instanceof Error ? (caught.stack ?? caught.message) : String(caught));
      process.exitCode = 1;
    },
  );
}
