/**
 * The command that proves a refused Claude login clears when the person
 * signs in again (docs/quota.md, "A refusal and the sign-in it was about"):
 *   pnpm prove:refused-clears
 *
 * It needs this checkout's installed dependencies (the boxed client is the
 * SDK's own copy) and nothing else: it reads no login, starts no sign-in,
 * touches no app data folder, and sends nothing over the network. The live
 * check against the person's real login is another command, and an opt-in
 * one (`scripts/canary-claude-shape.ts`). Exit 0 when every step held, 1
 * when one did not, 2 for a bad argument. Node 24 strips the types; the core
 * loads through Vite (`scripts/moduleRunner.ts`).
 */

import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";
import type * as RefusedClears from "./refused-clears.ts";

export type RefusedClearsModule = typeof RefusedClears;

const USAGE = `prove-refused-clears: run the refused-login flow against a stub and say what held

  --help    this text

Nothing real is read or sent: a throwaway HOME, a dummy token, a local stub API.
`;

export type MainDeps = {
  load: () => Promise<{ module: RefusedClearsModule; close?: () => Promise<void> }>;
  print?: (line: string) => void;
};

export async function loadThroughVite(): ReturnType<MainDeps["load"]> {
  const runner = await openModuleRunner();
  try {
    const module = await runner.import<RefusedClearsModule>(
      join(REPO_ROOT, "scripts", "refused-clears.ts"),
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
  if (argv.length > 0) {
    console.error(`unknown argument: ${argv[0]}`);
    console.error(USAGE);
    return 2;
  }
  const { module, close } = await deps.load();
  try {
    const report = await module.proveRefusedClears();
    print(module.describeProof(report));
    return report.ok ? 0 : 1;
  } finally {
    await close?.();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
      // The boxed client's last timers are not worth waiting for: the answer is printed.
      setTimeout(() => process.exit(code), 100).unref();
    },
    (caught: unknown) => {
      console.error(caught instanceof Error ? (caught.stack ?? caught.message) : String(caught));
      process.exitCode = 1;
    },
  );
}
