import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { constants } from "node:os";
import { type Failure, failureOf, refused } from "../../lib/protocol.ts";
import type { ContainerDriver } from "./driver.ts";
import { type Ledger, nameOf } from "./ledger.ts";
import type { Runtime } from "./runtimes.ts";

/** The exit code when the command never ran or lost its environment. The failure file says why. */
export const DRIVER_FAILED = 125;

/** Names the runtime's own program reads: setting one for the command would steer the program instead. */
const STEERS_RUNTIME =
  /^(?:(?:DOCKER|BUILDKIT|PODMAN|CONTAINERS?|REGISTRY|LD|DYLD|XDG|WORKENV)_.*|NODE_OPTIONS|PATH|HOME|TMPDIR|SSH_AUTH_SOCK)$/;

/**
 * Ends every process that carries the exec's tag. A runtime's client leaves
 * its command running when the client ends, and a command can have children,
 * which inherit the tag.
 */
const SWEEP = `
sweep() {
  hit=1
  for process in /proc/[0-9]*; do
    if grep -qs "WORKENV_EXEC=$1" "$process/environ"; then
      kill "-$2" "\${process#/proc/}" 2>/dev/null && hit=0
    fi
  done
  return $hit
}
sweep "$1" TERM || exit 1
for turn in 1 2 3 4 5 6 7 8 9 10; do
  sleep 0.1
  sweep "$1" 0 || exit 0
done
sweep "$1" KILL
exit 0
`;

export type ExecRequest = {
  id: string;
  names: readonly string[];
  command: readonly string[];
  failureFile?: string;
};

/** The exec face: this process's own streams become the command's, and its exit code comes back. */
export async function exec(
  driver: ContainerDriver,
  runtime: Runtime,
  ledger: Ledger,
  { id, names, command, failureFile }: ExecRequest,
): Promise<number> {
  const fail = async (failure: Failure) => {
    if (failureFile) await writeFile(failureFile, JSON.stringify(failure));
    else console.error(failure.message);
    return DRIVER_FAILED;
  };
  try {
    for (const name of names) {
      if (STEERS_RUNTIME.test(name)) throw refused(`env.${name}`, "this name steers the driver");
      if (process.env[name] === undefined) throw refused(`env.${name}`, "it has no value here");
    }
    if ((await ledger.marked(id, "destroyed")) !== undefined) {
      throw refused("id", "this environment was destroyed");
    }
  } catch (error) {
    return fail(failureOf(error));
  }

  const container = nameOf(id);
  const tag = randomUUID();
  const child = spawn(runtime.name, runtime.execArgs(container, tag, names, command), {
    stdio: "inherit",
    windowsHide: true,
  });
  const stopped = onStop(async () => {
    const sweep = () => runtime.run(container, SWEEP, [tag]);
    const found = await sweep();
    await ended(child, () => child.kill("SIGKILL"));
    // The runtime may still have been starting the command.
    if (found.code !== 0) await sweep();
  });
  const code = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exit, signal) =>
      resolve(exit ?? 128 + constants.signals[signal as NodeJS.Signals]),
    );
  });
  const signal = await stopped();
  if (signal) return 128 + constants.signals[signal];
  if (code === 0) return 0;
  // Any other code can be the command's own or the runtime's, so ask whether the environment is still there.
  const failure = await driver.execFailure(id);
  return failure ? fail(failure) : code;
}

/** Waits a moment for the client to pass on the command's last output, then ends it. */
async function ended(child: ChildProcess, kill: () => void): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(kill, 500);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Runs `stop` once on the first ending signal. The answer waits for it, and names the signal if one came. */
function onStop(stop: () => Promise<void>): () => Promise<NodeJS.Signals | undefined> {
  let stopping: Promise<NodeJS.Signals> | undefined;
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      stopping ??= stop().then(() => signal);
    });
  }
  return async () => stopping;
}
