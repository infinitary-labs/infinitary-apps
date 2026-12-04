import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configureClaudeClient } from "@core/claude/claudeCli";
import { configureClaudeSetupToken, setupTokenConfigured } from "@core/claude/claudeSetupToken";
import { claudeTokenPoolConfigured, configureClaudeTokenPool } from "@core/claude/claudeTokenPool";
import { resetLoginPathForTests } from "@core/hostEnv";
import {
  claudeQuotaSourceConfigured,
  configureClaudeQuotaSource,
} from "@core/quota/claudeQuotaSource";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { applyRunSettings, readRunSettings } from "./runSettings";

/**
 * The settings file a run names (docs/run.md, "A settings file"; INF-1228's
 * approved plan, piece 4: "`--settings <file>` names a file of settings.
 * With it, the app finds programs where the file says and asks no login
 * shell"). The folders below are the ones a Mac with Homebrew and nvm, or a
 * Linux account, would list.
 */

const HOMEBREW_AND_NVM = [
  "/opt/homebrew/bin",
  "/Users/fm/.nvm/versions/node/v22.11.0/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

function settingsFile(text: string, name = "infinitary.json"): { dir: string; file: string } {
  const dir = scratchDir("infinitary-run-settings-");
  const file = join(dir, name);
  writeFileSync(file, text);
  return { dir, file };
}

afterEach(() => {
  configureClaudeTokenPool(undefined);
  configureClaudeSetupToken(undefined);
  configureClaudeQuotaSource(undefined);
  configureClaudeClient(undefined);
  resetLoginPathForTests();
});

describe("a run's settings file", () => {
  it("lists the folders where programs are, in the file's order", () => {
    const { file } = settingsFile(`${JSON.stringify({ path: HOMEBREW_AND_NVM }, null, 2)}\n`);
    expect(readRunSettings(file)).toEqual({
      ok: true,
      file,
      settings: { path: HOMEBREW_AND_NVM },
    });
  });

  it("names the one client every launch uses, a full path or nothing", () => {
    const named = settingsFile(
      JSON.stringify({ path: ["/usr/bin"], claudeClient: "/Users/fm/.local/bin/claude-wrapper" }),
    );
    expect(readRunSettings(named.file)).toEqual({
      ok: true,
      file: named.file,
      settings: { path: ["/usr/bin"], claudeClient: "/Users/fm/.local/bin/claude-wrapper" },
    });
    for (const claudeClient of ["claude", "~/bin/claude", 7]) {
      const reading = readRunSettings(
        settingsFile(JSON.stringify({ path: ["/usr/bin"], claudeClient })).file,
      );
      expect(reading.ok ? "used" : reading.reason).toBe(
        '"claudeClient" must be a full path to the client, such as /Users/fm/.local/bin/claude',
      );
    }
  });

  it("names the program that prints the Claude setup token, a full path then its arguments", () => {
    const command = [
      "/usr/bin/security",
      "find-generic-password",
      "-s",
      "claude-setup-token",
      "-w",
    ];
    const named = settingsFile(
      JSON.stringify({ path: ["/usr/bin"], claudeSetupTokenCommand: command }),
    );
    expect(readRunSettings(named.file)).toEqual({
      ok: true,
      file: named.file,
      settings: { path: ["/usr/bin"], claudeSetupTokenCommand: command },
    });
    for (const claudeSetupTokenCommand of [
      "/usr/bin/security -w",
      [],
      ["security", "-w"],
      ["/usr/bin/security", 7],
      7,
    ]) {
      const reading = readRunSettings(
        settingsFile(JSON.stringify({ path: ["/usr/bin"], claudeSetupTokenCommand })).file,
      );
      expect(reading.ok ? "used" : reading.reason).toContain(
        '"claudeSetupTokenCommand" must be a list',
      );
    }
  });

  it("names where the Claude allowance comes from, one file or one program, never both", () => {
    const file = "/Users/fm/.config/claude-usage.json";
    const command = ["/usr/local/bin/claude-usage", "--json"];
    const withFile = settingsFile(JSON.stringify({ path: ["/usr/bin"], claudeQuotaFile: file }));
    expect(readRunSettings(withFile.file)).toEqual({
      ok: true,
      file: withFile.file,
      settings: { path: ["/usr/bin"], claudeQuotaFile: file },
    });
    const withCommand = settingsFile(
      JSON.stringify({ path: ["/usr/bin"], claudeQuotaCommand: command }),
    );
    expect(readRunSettings(withCommand.file)).toEqual({
      ok: true,
      file: withCommand.file,
      settings: { path: ["/usr/bin"], claudeQuotaCommand: command },
    });

    const refused = (settings: Record<string, unknown>) => {
      const reading = readRunSettings(
        settingsFile(JSON.stringify({ path: ["/usr/bin"], ...settings })).file,
      );
      return reading.ok ? "used" : reading.reason;
    };
    for (const claudeQuotaFile of ["claude-usage.json", 7, ""]) {
      expect(refused({ claudeQuotaFile })).toContain('"claudeQuotaFile" must be a full path');
    }
    for (const claudeQuotaCommand of ["/usr/bin/true", [], ["true"], ["/usr/bin/true", 7], 7]) {
      expect(refused({ claudeQuotaCommand })).toContain('"claudeQuotaCommand" must be a list');
    }
    expect(refused({ claudeQuotaFile: file, claudeQuotaCommand: command })).toContain(
      "both name the allowance's source",
    );
  });

  it("names a pool of setup-token files and the one place their allowance is read from", () => {
    const tokens = [
      { account: "mel@example.com", file: "/Users/fm/.config/claude-tokens/mel@example.com.token" },
      { account: "shared@example.com", file: "/Users/fm/.config/claude-tokens/shared.token" },
    ];
    const withUrl = settingsFile(
      JSON.stringify({
        path: ["/usr/bin"],
        claudeTokenPool: {
          tokens,
          quota: { url: "http://100.64.0.9:8794/fm_quota/{account}", allowInsecureTransport: true },
        },
      }),
    );
    expect(readRunSettings(withUrl.file)).toEqual({
      ok: true,
      file: withUrl.file,
      settings: {
        path: ["/usr/bin"],
        claudeTokenPool: {
          tokens,
          quota: { url: "http://100.64.0.9:8794/fm_quota/{account}", allowInsecureTransport: true },
        },
      },
    });
    const withFile = settingsFile(
      JSON.stringify({
        path: ["/usr/bin"],
        claudeTokenPool: { tokens, quota: { file: "/var/quota/{account}.json" } },
      }),
    );
    expect(readRunSettings(withFile.file)).toMatchObject({ ok: true });
    const bare = settingsFile(JSON.stringify({ path: ["/usr/bin"], claudeTokenPool: { tokens } }));
    expect(readRunSettings(bare.file)).toMatchObject({
      ok: true,
      settings: { claudeTokenPool: { tokens } },
    });
  });

  it("refuses a pool that cannot be used, naming the key and never a token's value", () => {
    const good = { account: "mel@example.com", file: "/Users/fm/.config/claude-tokens/mel.token" };
    const refused = (claudeTokenPool: unknown) => {
      const reading = readRunSettings(
        settingsFile(JSON.stringify({ path: ["/usr/bin"], claudeTokenPool })).file,
      );
      return reading.ok ? "used" : reading.reason;
    };
    for (const pool of [[good], "tokens", { tokens: [] }, { tokens: "x" }, null]) {
      expect(refused(pool)).toContain('"claudeTokenPool"');
    }
    expect(refused({ tokens: [{ account: "", file: good.file }] })).toContain('"account"');
    expect(refused({ tokens: [{ account: "mel@example.com", file: "mel.token" }] })).toContain(
      "full path",
    );
    expect(refused({ tokens: [good, { ...good, file: "/Users/fm/other.token" }] })).toContain(
      "twice",
    );
    expect(refused({ tokens: [good], quota: { url: "https://q.example.com/one" } })).toContain(
      "{account}",
    );
    expect(
      refused({ tokens: [good], quota: { url: "http://100.64.0.9:8794/fm_quota/{account}" } }),
    ).toContain("allowInsecureTransport");
    expect(
      refused({
        tokens: [good],
        quota: { url: "https://q.example.com/{account}", file: "/var/quota/{account}.json" },
      }),
    ).toContain("keep one");
    expect(refused({ tokens: [good], quota: { file: "quota.json" } })).toContain("full path");

    // A token's value belongs in a file the person keeps, never in this one, and is never echoed back.
    const secret = "sk-ant-oat01-settings-not-a-real-token-5555555555";
    const reason = refused({ tokens: [{ ...good, token: secret }] });
    expect(reason).toContain('"token"');
    expect(reason).not.toContain(secret);
  });

  it("refuses a pool beside a setup token command, since each names where the token comes from", () => {
    const reading = readRunSettings(
      settingsFile(
        JSON.stringify({
          path: ["/usr/bin"],
          claudeSetupTokenCommand: ["/usr/bin/security", "-w"],
          claudeTokenPool: {
            tokens: [
              { account: "mel@example.com", file: "/Users/fm/.config/claude-tokens/mel.token" },
            ],
          },
        }),
      ).file,
    );
    expect(reading.ok ? "used" : reading.reason).toContain("keep one");
  });

  it("finds a file named from where the command ran, and names it in full", () => {
    const { dir, file } = settingsFile(JSON.stringify({ path: ["/home/fm/.local/bin"] }));
    expect(readRunSettings("infinitary.json", dir)).toMatchObject({ ok: true, file });
    expect(readRunSettings("missing.json", dir)).toEqual({
      ok: false,
      file: join(dir, "missing.json"),
      reason: "there is no file there",
    });
  });

  it("says why it cannot use a file, so a mistake never starts a run that guesses", () => {
    const reasons = Object.fromEntries(
      Object.entries({
        "not JSON": '{ "path": ["/usr/bin", ] }',
        "a list": '["/usr/bin", "/bin"]',
        "a misspelled setting": '{ "paths": ["/usr/bin"] }',
        "no path": "{}",
        "one string": '{ "path": "/opt/homebrew/bin:/usr/bin" }',
        "a folder from home": '{ "path": ["~/bin", "/usr/bin"] }',
        "two folders in one": '{ "path": ["/opt/homebrew/bin:/usr/bin"] }',
      }).map(([label, text]) => {
        const reading = readRunSettings(settingsFile(text).file);
        return [label, reading.ok ? "used" : reading.reason];
      }),
    );
    expect(reasons).toEqual({
      "not JSON": expect.stringMatching(/^it is not JSON \(.+\)$/),
      "a list": 'it must hold one object, such as { "path": ["/usr/bin", "/bin"] }',
      "a misspelled setting": 'it holds a setting Infinitary does not know, "paths"',
      "no path": 'it names no "path"',
      "one string": '"path" must be a list of folders',
      "a folder from home":
        '"~/bin" in "path" is not a full folder path, such as /opt/homebrew/bin',
      "two folders in one":
        '"/opt/homebrew/bin:/usr/bin" in "path" holds ":", so it names more than one folder',
    });
  });

  it("says a folder is not a file", () => {
    const dir = scratchDir("infinitary-run-settings-");
    mkdirSync(join(dir, "infinitary.json"));
    expect(readRunSettings(join(dir, "infinitary.json"))).toMatchObject({
      ok: false,
      reason: "it is a folder, not a file",
    });
  });
});

describe("making a run's settings its own", () => {
  it("sets where the setup token and the allowance come from, and clears what the file leaves out", () => {
    applyRunSettings({
      path: ["/usr/bin"],
      claudeSetupTokenCommand: ["/usr/bin/security", "-w"],
      claudeQuotaFile: "/Users/fm/.config/claude-usage.json",
    });
    expect(setupTokenConfigured()).toBe(true);
    expect(claudeQuotaSourceConfigured()).toBe(true);

    applyRunSettings({ path: ["/usr/bin"] });
    expect(setupTokenConfigured()).toBe(false);
    expect(claudeQuotaSourceConfigured()).toBe(false);

    applyRunSettings({ path: ["/usr/bin"], claudeQuotaCommand: ["/usr/local/bin/claude-usage"] });
    expect(claudeQuotaSourceConfigured()).toBe(true);
  });

  it("sets the pool of setup tokens, and clears it when the file leaves it out", () => {
    applyRunSettings({
      path: ["/usr/bin"],
      claudeTokenPool: {
        tokens: [{ account: "mel@example.com", file: "/Users/fm/.config/claude-tokens/mel.token" }],
        quota: { file: "/var/quota/{account}.json" },
      },
    });
    expect(claudeTokenPoolConfigured()).toBe(true);

    applyRunSettings({ path: ["/usr/bin"] });
    expect(claudeTokenPoolConfigured()).toBe(false);
  });
});

describe("claudeTokenFolder", () => {
  it("reads a full path and refuses anything else", () => {
    const good = settingsFile(
      JSON.stringify({
        path: HOMEBREW_AND_NVM,
        claudeTokenFolder: "/Users/fm/.config/claude-tokens",
      }),
    );
    const read = readRunSettings(good.file);
    expect(read.ok && read.settings.claudeTokenFolder).toBe("/Users/fm/.config/claude-tokens");
    for (const bad of ["tokens", 5, ["/x"]]) {
      const refused = readRunSettings(
        settingsFile(JSON.stringify({ path: HOMEBREW_AND_NVM, claudeTokenFolder: bad })).file,
      );
      expect(refused.ok).toBe(false);
      expect(!refused.ok && refused.reason).toContain('"claudeTokenFolder" must be a full path');
    }
  });
});
