import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { WAIT_COMMAND } from "@shared/waitCommand";
import { afterEach, describe, expect, it } from "vitest";
import { checkoutScratchDir, scratchDir } from "../../../tests/helpers/scratchDirs";
import { buildCrewmateSystemPrompt, CREWMATE_WAIT_LINE } from "../pi/piResources";
import { runsAppCommand } from "../policy/actionKinds";
import type { SessionSpec } from "../session/session";
import { APP_TOOL_COMMANDS } from "./appToolRegistry";
import { containedCrewSpec, crewCommandTool } from "./crewCommandTool";
import { AXI_ADDRESS_ENV, AXI_KEY_ENV } from "./names";

const AXI_BIN = resolve(__dirname, "../../../resources/axi-bin");
const WAIT_BIN = join(AXI_BIN, WAIT_COMMAND);

function runWait(
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string; elapsedMs: number }> {
  const started = performance.now();
  return new Promise((done) => {
    const child = spawn(WAIT_BIN, args, {
      env: env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (code) => {
      done({ code, stdout, stderr, elapsedMs: performance.now() - started });
    });
  });
}

function startServer(
  handler: (reqUrl: string, res: import("node:http").ServerResponse) => void,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => handler(req.url ?? "/", res));
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolveServer({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("infinitary-wait-axi", () => {
  const servers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const close = servers.pop();
      if (close) await close();
    }
  });

  function tempDir(): string {
    return scratchDir("infinitary-wait-test-");
  }

  it("exits 0 when the file appears, naming the hold", async () => {
    const target = join(tempDir(), "ready.txt");
    const run = runWait(["--file", target, "--timeout", "10", "--interval", "0.1"]);
    await new Promise((r) => setTimeout(r, 150));
    writeFileSync(target, "ready\n");
    const result = await run;
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`infinitary-wait-axi held: file exists: ${target}`);
  });

  it("exits 124 on file timeout, naming the timeout and missing path", async () => {
    const target = join(tempDir(), "never.txt");
    const result = await runWait(["--file", target, "--timeout", "1", "--interval", "0.1"]);
    expect(result.code).toBe(124);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(900);
    expect(result.stdout).toContain(
      `infinitary-wait-axi timed out after 1s: file did not appear: ${target}`,
    );
  });

  it("exits 0 when the URL answers", async () => {
    const server = await startServer((_reqUrl, res) => {
      res.statusCode = 204;
      res.end();
    });
    servers.push(server.close);
    const url = `${server.baseUrl}/ready`;
    const result = await runWait(["--url", url, "--timeout", "10", "--interval", "0.1"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`infinitary-wait-axi held: URL answered: ${url}`);
  });

  it("exits 124 on URL timeout when the URL keeps failing", async () => {
    const server = await startServer((_reqUrl, res) => {
      res.statusCode = 500;
      res.end();
    });
    servers.push(server.close);
    const url = `${server.baseUrl}/fail`;
    const result = await runWait(["--url", url, "--timeout", "1", "--interval", "0.1"]);
    expect(result.code).toBe(124);
    expect(result.stdout).toContain(
      `infinitary-wait-axi timed out after 1s: URL did not answer: ${url}`,
    );
  });

  it("passes -q and -g to curl and caps each try at remaining time", async () => {
    const fakeHome = tempDir();
    writeFileSync(join(fakeHome, ".curlrc"), "fail-with-body\nrequest = INVALID\n");
    let seenPath = "";
    const braceServer = await startServer((reqUrl, res) => {
      seenPath = reqUrl;
      res.statusCode = 204;
      res.end();
    });
    servers.push(braceServer.close);
    const braceUrl = `${braceServer.baseUrl}/items/{a,b}`;
    const braceResult = await runWait(["--url", braceUrl, "--timeout", "5", "--interval", "0.1"], {
      ...process.env,
      HOME: fakeHome,
    });
    expect(braceResult.code).toBe(0);
    expect(seenPath).toBe("/items/{a,b}");

    const hangServer = await startServer((_reqUrl, _res) => {});
    servers.push(hangServer.close);
    const hangUrl = `${hangServer.baseUrl}/hang`;
    const hangResult = await runWait(["--url", hangUrl, "--timeout", "1", "--interval", "0.1"]);
    expect(hangResult.code).toBe(124);
    expect(hangResult.elapsedMs).toBeLessThan(4000);
  });

  it("keeps decimal formatting locale-independent with a comma-emitting awk on PATH", async () => {
    const shimDir = checkoutScratchDir("infinitary-wait-awk-");
    const marker = join(shimDir, "called-with-c");
    const realAwk = "/usr/bin/awk";
    writeFileSync(
      join(shimDir, "awk"),
      `#!/usr/bin/env bash
if [ "\${LC_ALL:-}" = "C" ]; then
  printf '1' >> "${marker}"
  exec "${realAwk}" "$@"
fi
out=$("${realAwk}" "$@")
status=$?
printf '%s\\n' "\${out//./,}"
exit "$status"
`,
      { mode: 0o755 },
    );
    const shimEnv = {
      ...process.env,
      LC_ALL: "en_US.utf8",
      LC_NUMERIC: "en_US.utf8",
      PATH: `${shimDir}:${process.env.PATH ?? ""}`,
    };

    const missingFile = join(tempDir(), "locale-missing.txt");
    const fileResult = await runWait(
      ["--file", missingFile, "--timeout", "1", "--interval", "0.1"],
      shimEnv,
    );
    expect(fileResult.code).toBe(124);
    expect(fileResult.stdout).toContain("infinitary-wait-axi timed out after 1s:");

    const failServer = await startServer((_reqUrl, res) => {
      res.statusCode = 500;
      res.end();
    });
    servers.push(failServer.close);
    const urlResult = await runWait(
      ["--url", `${failServer.baseUrl}/fail`, "--timeout", "1", "--interval", "0.1"],
      shimEnv,
    );
    expect(urlResult.code).toBe(124);
    expect(urlResult.stdout).toContain(
      "infinitary-wait-axi timed out after 1s: URL did not answer:",
    );
    expect(readFileSync(marker, "utf8").length).toBeGreaterThanOrEqual(4);
  });

  it("validates flags, explains background start in help, and rejects --command", async () => {
    const help = await runWait(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("infinitary-wait-axi --file");
    expect(help.stdout).toContain("background");

    const command = await runWait(["--command", "true", "--timeout", "5"]);
    expect(command.code).toBe(2);
    expect(command.stderr).toContain("--url and --file");

    const missing = await runWait(["--timeout", "5"]);
    expect(missing.code).toBe(2);

    const both = await runWait([
      "--url",
      "http://127.0.0.1:1",
      "--file",
      "/tmp/x",
      "--timeout",
      "5",
    ]);
    expect(both.code).toBe(2);

    const badTimeout = await runWait(["--file", "/tmp/x", "--timeout", "0"]);
    expect(badTimeout.code).toBe(2);

    const badUrl = await runWait(["--url", "ftp://example.com/file", "--timeout", "5"]);
    expect(badUrl.code).toBe(2);

    const existing = join(tempDir(), "present.txt");
    writeFileSync(existing, "ok\n");
    const octalEight = await runWait(["--file", existing, "--timeout", "08"]);
    expect(octalEight.code).toBe(0);
    expect(octalEight.stdout).toContain(`infinitary-wait-axi held: file exists: ${existing}`);

    const missingFile = join(tempDir(), "missing-01.txt");
    const leadingZero = await runWait([
      "--file",
      missingFile,
      "--timeout",
      "01",
      "--interval",
      "0.1",
    ]);
    expect(leadingZero.code).toBe(124);
    expect(leadingZero.stdout).toContain("infinitary-wait-axi timed out after 1s:");
  });

  it("keeps infinitary-wait-axi out of APP_TOOL_COMMANDS so the action gate holds it", () => {
    expect(APP_TOOL_COMMANDS.some((def) => (def.command as string) === WAIT_COMMAND)).toBe(false);
    expect(runsAppCommand(`${WAIT_COMMAND} --file ready --timeout 30`)).toBe(false);
  });

  it("refuses infinitary-wait-axi in sandboxed and contained command tool modes", async () => {
    const cwd = tempDir();
    const shell = {
      env: {
        [AXI_ADDRESS_ENV]: "http://127.0.0.1:1",
        [AXI_KEY_ENV]: join(cwd, "key"),
      },
      path: [],
      command: "sh",
    };

    const sandboxTool = crewCommandTool(shell, cwd);
    await expect(
      sandboxTool.run(
        { command: `${WAIT_COMMAND} --file ready --timeout 10` },
        new AbortController().signal,
      ),
    ).rejects.toThrow(`run ${WAIT_COMMAND} directly in your shell`);
    await expect(
      sandboxTool.run({ command: `${WAIT_COMMAND} --help` }, new AbortController().signal),
    ).rejects.toThrow(`run ${WAIT_COMMAND} directly in your shell`);
    await expect(
      sandboxTool.run({ command: `${WAIT_COMMAND} -h` }, new AbortController().signal),
    ).rejects.toThrow(`run ${WAIT_COMMAND} directly in your shell`);

    const contained = containedCrewSpec(
      { cwd, shell, tools: [], instructions: { base: "" } } as unknown as SessionSpec,
      { enter: "/usr/bin/docker", runtime: "docker" },
    );
    const containedTool = contained.tools[0];
    if (!containedTool) throw new Error("expected contained tool");
    await expect(
      containedTool.run(
        { command: `${WAIT_COMMAND} --url http://127.0.0.1:8080 --timeout 10` },
        new AbortController().signal,
      ),
    ).rejects.toThrow("is not in the container: wait with a short loop in a background command");
    await expect(
      containedTool.run({ command: `${WAIT_COMMAND} --help` }, new AbortController().signal),
    ).rejects.toThrow("is not in the container: wait with a short loop in a background command");
  });

  it("serves CREWMATE_WAIT_LINE to Pi and Claude only, never Antigravity or when wait is off", () => {
    const baseArgs = [
      true,
      false,
      undefined,
      undefined,
      false,
      false,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    ] as const;

    const piOn = buildCrewmateSystemPrompt("pi", ...baseArgs, true);
    const claudeOn = buildCrewmateSystemPrompt("claude", ...baseArgs, true);
    const antigravityOn = buildCrewmateSystemPrompt("antigravity", ...baseArgs, true);
    const piOff = buildCrewmateSystemPrompt("pi", ...baseArgs, false);
    const claudeOff = buildCrewmateSystemPrompt("claude", ...baseArgs, undefined);

    expect(piOn).toContain(CREWMATE_WAIT_LINE);
    expect(claudeOn).toContain(CREWMATE_WAIT_LINE);
    expect(antigravityOn).not.toContain(CREWMATE_WAIT_LINE);
    expect(piOff).not.toContain(CREWMATE_WAIT_LINE);
    expect(claudeOff).not.toContain(CREWMATE_WAIT_LINE);
    expect(CREWMATE_WAIT_LINE).toContain("background command");
    expect(CREWMATE_WAIT_LINE).toContain("shell time limit longer than the wait");
  });

  it("ships matching Windows launcher beside infinitary-wait-axi", () => {
    const loadCmd = readFileSync(join(AXI_BIN, "infinitary-load-axi.cmd"));
    const waitCmd = readFileSync(join(AXI_BIN, "infinitary-wait-axi.cmd"));
    expect(waitCmd.equals(loadCmd)).toBe(true);
  });
});
