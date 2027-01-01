import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { handedSettings, handedWindowsShellEnv, windowsEnvValue } from "./claudeSettingsFile";

const on = vi.hoisted(() => ({ platform: process.platform as NodeJS.Platform }));
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => on.platform,
}));

/**
 * INF-19705: where the client's own configuration file names another gateway
 * address or other headers, the person's go in a settings file of mode 0600,
 * named by its path.
 * `claudeAccess.test.ts` says which starts get a file and when it goes, and
 * `claudeAccess.integration.test.ts` runs the client on one.
 */

const SETTINGS = {
  apiKeyHelper: "~/bin/gateway-token --profile work",
  env: {
    ANTHROPIC_BASE_URL: "https://llm-gateway.example.com/team",
    ANTHROPIC_CUSTOM_HEADERS: 'X-Route: {"tier": "gold"}\r\nX-Note: caf\u00e9',
  },
};

/** A temporary folder of the case's own, as the app finds it on every system. */
function temporaryFolder(): string {
  const dir = scratchDir("infinitary-claude-settings-test-");
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, dir);
  return dir;
}

// The Claude SDK writes this on import, which the shared-worker guard counts as a leak.
const clearSdkWrite = () => {
  delete process.env.NoDefaultCurrentDirectoryInExePath;
};

afterEach(() => {
  on.platform = process.platform;
  vi.unstubAllEnvs();
  clearSdkWrite();
});

afterAll(clearSdkWrite);

describe("a client start's settings file", () => {
  it("holds the settings, at mode 0600, until it is removed", async () => {
    const temporary = temporaryFolder();
    const { settings, remove } = await handedSettings(SETTINGS);
    const file = settings as string;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(SETTINGS);
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    }
    await remove();
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("leaves nothing behind when it cannot be written", async () => {
    const temporary = temporaryFolder();
    const env = {
      toJSON: () => {
        throw new Error("ENOSPC: no space left on device, write");
      },
    } as unknown as Record<string, string>;
    await expect(handedSettings({ env })).rejects.toThrow("ENOSPC");
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("takes away the file of an app that stopped first, and no running app's", async () => {
    const temporary = temporaryFolder();
    // No system numbers a process this high.
    const stopped = `infinitary-claude-settings-${2 ** 30}-5f0c`;
    const running = `infinitary-claude-settings-${process.ppid}-5f0c`;
    const others = ["infinitary-claude-settings-notes", "infinitary-step-1"];
    for (const name of [stopped, running, ...others]) mkdirSync(join(temporary, name));
    await (await handedSettings(SETTINGS)).remove();
    expect(readdirSync(temporary).sort()).toEqual([running, ...others].sort());
  });

  it.skipIf(process.platform === "win32")(
    "leaves a stopped app's file of another user",
    async () => {
      const temporary = temporaryFolder();
      const stopped = `infinitary-claude-settings-${2 ** 30}-5f0c`;
      mkdirSync(join(temporary, stopped));
      const user = process.getuid?.() ?? 0;
      const asked = vi.spyOn(process, "getuid").mockReturnValue(user + 1);
      try {
        await (await handedSettings(SETTINGS)).remove();
      } finally {
        asked.mockRestore();
      }
      expect(readdirSync(temporary)).toEqual([stopped]);
    },
  );
});

describe("a Windows coding client's CLAUDE_ENV_FILE", () => {
  it("writes exec </dev/null without gateway unsets when no gateway key is present", async () => {
    const temporary = temporaryFolder();
    const { file, remove } = await handedWindowsShellEnv({ unsetGatewayKeys: false });
    expect(readFileSync(file, "utf8")).toBe("exec </dev/null\n");
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    }
    await remove();
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("unsets gateway keys and chains a person's existing CLAUDE_ENV_FILE when given", async () => {
    const temporary = temporaryFolder();
    const { file, remove } = await handedWindowsShellEnv({
      unsetGatewayKeys: true,
      existingEnvFile: "C:\\Users\\Sam's PC\\.claude\\env.sh",
    });
    expect(readFileSync(file, "utf8")).toBe(
      [
        "exec </dev/null",
        "unset ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY",
        "if [ -r 'C:/Users/Sam'\\''s PC/.claude/env.sh' ]; then . 'C:/Users/Sam'\\''s PC/.claude/env.sh'; fi",
        "",
      ].join("\n"),
    );
    await remove();
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("removes leftover env-file folders from stopped apps and keeps running ones", async () => {
    const temporary = temporaryFolder();
    const stopped = `infinitary-claude-env-${2 ** 30}-5f0c`;
    const running = `infinitary-claude-env-${process.ppid}-5f0c`;
    for (const name of [stopped, running]) mkdirSync(join(temporary, name));
    await (await handedWindowsShellEnv({ unsetGatewayKeys: false })).remove();
    expect(readdirSync(temporary)).toEqual([running]);
  });

  it("reads Windows env values case-insensitively in code-unit order and trims blanks", () => {
    expect(
      windowsEnvValue(
        { Claude_Env_File: "C:\\lower.sh", CLAUDE_ENV_FILE: "C:\\upper.sh" },
        "CLAUDE_ENV_FILE",
      ),
    ).toBe("C:\\upper.sh");
    expect(windowsEnvValue({ Claude_Env_File: "   " }, "CLAUDE_ENV_FILE")).toBeUndefined();
  });

  it("wires mixed-case CLAUDE_ENV_FILE chaining, organizationKeys, container skip, and cleanup in rolling sessions", async () => {
    on.platform = "win32";
    const configDir = scratchDir("infinitary-claude-win-env-cfg-");
    const rec1 = scratchDir("infinitary-claude-win-env-rec-");
    const rec2 = scratchDir("infinitary-claude-win-env-container-");
    const rec3 = scratchDir("infinitary-claude-win-env-fail-");
    const temporary = temporaryFolder();
    const binding = { backend: "claude", accountId: "acct_win_env" } as const;
    const model = { provider: "anthropic-claude", id: "claude-haiku-4-5" };

    // 1. Mixed-case Claude_Env_File + organizationKeys (no gateway key in options.env) + cleanup on exit
    const seen: { env?: NodeJS.ProcessEnv; script?: string } = {};
    const { factory, harness } = scriptedClaudeQuery({
      onInput: (_message, send) => {
        send({ type: "result", subtype: "success", is_error: false, result: "Aye." });
        send({ type: "system", subtype: "session_state_changed", state: "idle" });
      },
      ignoresEndOfInput: true,
    });
    const session = await scriptedClaudeFactory({
      configDir,
      env: () => ({ Claude_Env_File: "C:\\Users\\Sam\\.claude\\user.sh" }),
      accessSettings: async () => ({
        organizationKeys: ["ANTHROPIC_AUTH_TOKEN"],
      }),
      query: ({ prompt, options }) => {
        seen.env = options?.env;
        const envFile = options?.env?.CLAUDE_ENV_FILE;
        seen.script = envFile ? readFileSync(envFile, "utf8") : undefined;
        return factory({ prompt, options });
      },
    }).open(codingSpec({ binding, model, cwd: "/worktree", recordDir: rec1 }));
    await session.prompt("Say aye.");
    expect(seen.env?.CLAUDE_ENV_FILE).toBeDefined();
    expect(
      Object.keys(seen.env ?? {}).filter((k) => k.toUpperCase() === "CLAUDE_ENV_FILE"),
    ).toEqual(["CLAUDE_ENV_FILE"]);
    expect(seen.script).toBe(
      [
        "exec </dev/null",
        "unset ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY",
        "if [ -r 'C:/Users/Sam/.claude/user.sh' ]; then . 'C:/Users/Sam/.claude/user.sh'; fi",
        "",
      ].join("\n"),
    );
    session.dispose();
    harness().end();
    await session.closed();
    await scriptedRecordsFlushed();
    await vi.waitFor(() => expect(readdirSync(temporary)).toEqual([]));

    // 2. Container session (shell.enter set) skips handedWindowsShellEnv
    const fakeBash = join(configDir, "bash");
    writeFileSync(fakeBash, "", { mode: 0o755 });
    let containerOptions: Options | undefined;
    const containerQuery = scriptedClaudeQuery({
      onInput: (_message, send) => {
        send({ type: "result", subtype: "success", is_error: false, result: "Aye." });
        send({ type: "system", subtype: "session_state_changed", state: "idle" });
      },
      ignoresEndOfInput: true,
    });
    const container = await scriptedClaudeFactory({
      configDir,
      env: () => ({
        Claude_Env_File: "C:\\Users\\Sam\\.claude\\user.sh",
        CLAUDE_CODE_SHELL: fakeBash,
      }),
      query: ({ prompt, options }) => {
        containerOptions = options;
        return containerQuery.factory({ prompt, options });
      },
    }).open(
      codingSpec({
        binding,
        model,
        cwd: "/worktree",
        recordDir: rec2,
        shell: {
          path: [resolve(__dirname, "../../../resources/axi-bin")],
          env: {},
          enter: fakeBash,
        },
      }),
    );
    await container.prompt("Say aye.");
    expect(containerOptions?.env?.Claude_Env_File).toBe("C:\\Users\\Sam\\.claude\\user.sh");
    expect(readdirSync(temporary)).toEqual([]);
    container.dispose();
    containerQuery.harness().end();
    await container.closed();
    await scriptedRecordsFlushed();

    // 3. Failed client start removes the temp env-file folder
    const failing = await scriptedClaudeFactory({
      configDir,
      env: () => ({}),
      query: () => {
        throw new Error("spawn EAGAIN");
      },
    }).open(codingSpec({ binding, model, cwd: "/worktree", recordDir: rec3 }));
    await expect(failing.prompt("Say aye.")).rejects.toThrow("spawn EAGAIN");
    await vi.waitFor(() => expect(readdirSync(temporary)).toEqual([]));
    failing.dispose();
    await failing.closed();
    await scriptedRecordsFlushed();
  });
});
