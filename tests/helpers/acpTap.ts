/**
 * A pass-through between a client and an Agent Client Protocol program, for
 * a live check that must read what the program itself answered (the Cursor
 * backend's live test, `src/core/cursorAgent/cursorAgentTools.live.test.ts`,
 * read through `tests/helpers/cursorAgentLiveCheck.ts`). It starts the
 * program with the arguments it was given and the environment it was
 * started with. In the protocol's mode (`stdio` among the arguments) it
 * copies each line of its stdin to the program and each line the program
 * prints back, unchanged, and logs each protocol message either way; any
 * other run keeps the program's own output. A session request's tool
 * server key is logged only as present.
 *
 * Every line of the log names the program's process id (`pid`), so a reader
 * pairs a request with its answer inside one run: each run numbers its
 * requests from the start. The first line of a run also holds its
 * arguments, and a second one the watcher's process id.
 *
 * The client may kill this process outright (a deadline's SIGKILL), which
 * no handler here hears, so a watcher started apart from it ends the
 * program once this process is gone: asked to stop, then killed two
 * seconds later. The watcher ends as soon as the program does.
 *
 *   node tests/helpers/acpTap.ts <log.jsonl> <program> <arguments...>
 */

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [logPath, command, ...args] = process.argv.slice(2);
if (!logPath || !command) throw new Error("usage: acpTap.ts <log.jsonl> <program> ...");
const protocol = args.includes("stdio");

/** The watcher: `node -e WATCH <tap pid> <program pid> <log path>`. */
const WATCH = `
const { appendFileSync } = require("node:fs");
const [tap, program] = process.argv.slice(1, 3).map(Number);
const logPath = process.argv[3];
const log = (entry) => appendFileSync(logPath, JSON.stringify({ pid: program, ...entry }) + "\\n");
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
let since;
const poll = setInterval(() => {
  if (!alive(program)) process.exit(0);
  if (since === undefined) {
    if (alive(tap)) return;
    since = Date.now();
    log({ orphaned: true });
    try { process.kill(program, "SIGTERM"); } catch {}
    return;
  }
  if (Date.now() - since < 2000) return;
  clearInterval(poll);
  log({ killed: true });
  try { process.kill(program, "SIGKILL"); } catch {}
  process.exit(0);
}, 100);
`;

const child = spawn(command, args, {
  env: process.env,
  stdio: protocol ? ["pipe", "pipe", "inherit"] : "inherit",
});

function log(entry: Record<string, unknown>): void {
  appendFileSync(logPath as string, `${JSON.stringify({ pid: child.pid, ...entry })}\n`);
}

log({ args });
if (child.pid !== undefined) {
  const watcher = spawn(
    process.execPath,
    ["-e", WATCH, String(process.pid), String(child.pid), logPath],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  watcher.unref();
  log({ watcher: watcher.pid });
}
// The client stops the program through this process.
process.on("SIGTERM", () => child.kill("SIGTERM"));

type Header = { name: string; value: string };

function message(line: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(line) as unknown;
    return parsed && typeof parsed === "object" && "jsonrpc" in parsed
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function redacted(sent: Record<string, unknown>): Record<string, unknown> {
  const params = sent.params as { mcpServers?: { headers?: Header[] }[] } | undefined;
  if (!params || !Array.isArray(params.mcpServers)) return sent;
  return {
    ...sent,
    params: {
      ...params,
      mcpServers: params.mcpServers.map((server) => ({
        ...server,
        headers: (server.headers ?? []).map((header) => ({
          name: header.name,
          value: "(present)",
        })),
      })),
    },
  };
}

if (protocol && child.stdin && child.stdout) {
  const input = child.stdin;
  createInterface({ input: process.stdin }).on("line", (line) => {
    const sent = message(line);
    if (sent) log({ to: redacted(sent) });
    input.write(`${line}\n`);
  });
  process.stdin.on("end", () => input.end());
  createInterface({ input: child.stdout }).on("line", (line) => {
    const said = message(line);
    if (said) log({ from: said });
    process.stdout.write(`${line}\n`);
  });
}

child.once("error", (error) => {
  log({ error: error.message });
  process.exit(127);
});
child.once("close", (code, signal) => {
  log({ exited: code, signal });
  // Ends once every line already copied back has been written.
  process.stdout.write("", () => process.exit(code ?? 1));
});
