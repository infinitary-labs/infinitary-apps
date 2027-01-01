import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalReader } from "@shared/terminalReader";
import { beforeAll, describe, expect, it } from "vitest";
import { readyNodePty } from "../../../scripts/ready-node-pty";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { startStepTerminal } from "./stepTerminal";
import { Terminals } from "./terminals";

// A step's command in a real pseudoterminal of this system's, on each of the
// three the app runs on (docs/terminals.md, "A step in its card").

beforeAll(() => readyNodePty());

const windows = process.platform === "win32";

function step(
  posix: string,
  powershell: string,
  extra: { folder?: string; version?: string } = {},
) {
  return {
    run: {
      runId: randomUUID(),
      task: "t1",
      generation: 1,
      title: "Rebuild",
      command: windows ? powershell : posix,
      ...extra,
    },
    cols: 80,
    rows: 10,
  };
}

async function started(ask: ReturnType<typeof step>) {
  const terminals = new Terminals();
  const answer = await startStepTerminal(terminals, ask, hostEnv({ SHELL: "/bin/sh" }));
  const { runId } = ask.run;
  const reader = new TerminalReader(ask);
  let seen = "";
  const until = async (words: string) => {
    expect(answer).toEqual({ status: "started" });
    for (let reads = 0; reads < 200 && !seen.includes(words); reads++) {
      const next = await terminals.read(reader.next(runId, 500));
      if (next.state === "gone") break;
      seen += reader.take(next)?.data ?? "";
    }
    expect(seen).toContain(words);
  };
  return { terminals, answer, runId, until };
}

describe("a step's command in a terminal of the app's own", () => {
  it("answers a hidden prompt, and returns the exit status and output without what was typed", async () => {
    const folder = scratchDir("infinitary-terminal-");
    const { terminals, runId, until } = await started(
      step(
        `printf 'Password: '; stty -echo; read -r p; stty echo; echo; printf 'Name: '; read -r n; echo "got \${#p} in $(pwd)"; exit 3`,
        `$p = Read-Host -AsSecureString 'Password'; $n = Read-Host 'Name'; Write-Output "got $($p.Length) in $(Get-Location)"; exit 3`,
        { folder },
      ),
    );
    await until("Password: ");
    terminals.type(runId, "hunter2hunter2\r");
    await until("Name: ");
    terminals.type(runId, "ferdinand\r");
    await until("got 14 in ");
    const end = await terminals.ended(runId);
    expect(end?.exit).toBe(3);
    expect(end?.output).toContain("got 14 in ");
    expect(end?.output).toContain("Name:");
    expect(end?.output).not.toMatch(/hunter2|ferdinand/);
  }, 60_000);

  it("stops a command on Control+C and reports it failed", async () => {
    const { terminals, runId, until } = await started(
      step("echo ready; sleep 60", "Write-Output ready; Start-Sleep 60"),
    );
    await until("ready");
    terminals.type(runId, "\x03");
    expect((await terminals.ended(runId))?.exit).not.toBe(0);
  }, 60_000);

  it("tells the command the size a window chose", async () => {
    const { terminals, runId, until } = await started(
      step("read -r _; stty size; exit 0", '$null = Read-Host; "$([Console]::WindowWidth) wide"'),
    );
    terminals.resize(runId, { cols: 61, rows: 17 });
    terminals.type(runId, "\r");
    await until(windows ? "61 wide" : "17 61");
    expect((await terminals.ended(runId))?.exit).toBe(0);
  }, 60_000);

  it("starts nothing where the step's folder is missing or at another version", async () => {
    const folder = scratchDir("infinitary-terminal-");
    writeFileSync(join(folder, "kept"), "");
    const missing = await started(step("touch ran", "echo", { folder: join(folder, "none") }));
    expect(missing.answer).toMatchObject({ status: "not-run", reason: "folder-missing" });
    const other = await started(step("touch ran", "echo", { folder, version: "0".repeat(40) }));
    expect(other.answer).toMatchObject({ status: "not-run", reason: "folder-version" });
    expect(other.terminals.running).toBe(false);
  });
});
