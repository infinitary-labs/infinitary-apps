/**
 * A pass-through between a client and an Agent Client Protocol program, for
 * a live check that must read what the program itself answered (the Cursor
 * backend's live test, `src/core/cursorAgent/cursorAgentTools.live.test.ts`).
 * It starts the program with the arguments it was given and the environment
 * it was started with. In the protocol's mode (`stdio` among the arguments)
 * it copies each line of its stdin to the program and each line the program
 * prints back, unchanged, and logs each protocol message either way; any
 * other run keeps the program's own output. Every run logs the program's
 * process id, so a check can see it is gone. A session request's tool
 * server key is logged only as present.
 *
 *   node tests/helpers/acpTap.ts <log.jsonl> <program> <arguments...>
 */

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [logPath, command, ...args] = process.argv.slice(2);
if (!logPath || !command) throw new Error("usage: acpTap.ts <log.jsonl> <program> ...");
const protocol = args.includes("stdio");

function log(entry: Record<string, unknown>): void {
  appendFileSync(logPath as string, `${JSON.stringify(entry)}\n`);
}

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

const child = spawn(command, args, {
  env: process.env,
  stdio: protocol ? ["pipe", "pipe", "inherit"] : "inherit",
});
log({ pid: child.pid, args });
// The client stops the program through this process.
process.on("SIGTERM", () => child.kill("SIGTERM"));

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
