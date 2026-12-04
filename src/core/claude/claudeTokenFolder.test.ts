import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  configureClaudeSetupToken,
  readSetupToken,
  registerAppSetupTokens,
} from "./claudeSetupToken";
import {
  adoptDefaultTokenFolder,
  configureClaudeTokenFolder,
  defaultTokenFolder,
  describeScan,
  scanTokenFolder,
} from "./claudeTokenFolder";
import { configureClaudeTokenPool } from "./claudeTokenPool";

/**
 * Tokens a person already keeps in a folder (docs/claude-client.md, "A
 * folder of setup tokens"). Every token here is a made-up string in a
 * scratch folder.
 */

const TOKENS = {
  mel: "sk-ant-oat01-folder-mel-not-a-real-token-1111111111",
  shared: "sk-ant-oat01-folder-shared-not-a-real-token-2222222222",
} as const;

function folderWith(files: Record<string, { text: string; mode?: number }>): string {
  const dir = scratchDir("token-folder");
  for (const [name, { text, mode }] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), mode ?? 0o600);
  }
  return dir;
}

afterEach(() => {
  configureClaudeTokenFolder(undefined);
  registerAppSetupTokens(undefined);
  configureClaudeSetupToken(undefined);
  configureClaudeTokenPool(undefined);
});

describe("scanTokenFolder", () => {
  it("takes each private <account>.token file as a member and passes over the rest", async () => {
    const dir = folderWith({
      "mel@example.com.token": { text: TOKENS.mel },
      "shared.token": { text: TOKENS.shared },
      "open.token": { text: TOKENS.mel, mode: 0o644 },
      "mel@example.com.token.bak-1-revoked": { text: TOKENS.mel },
      "shared.token.new": { text: TOKENS.shared },
      "INDEX.md": { text: "notes" },
      ".hidden.token": { text: TOKENS.mel },
    });
    symlinkSync(join(dir, "shared.token"), join(dir, "linked.token"));
    mkdirSync(join(dir, "folder.token"));
    const scan = await scanTokenFolder(dir);
    expect(scan.tokens.map((token) => token.account)).toEqual(["mel@example.com", "shared"]);
    expect(scan.skipped).toEqual({ open: 1, notOwn: 0, notFile: 2 });
  });

  it("passes over a file another person owns", async () => {
    const dir = folderWith({ "mel.token": { text: TOKENS.mel } });
    const scan = await scanTokenFolder(dir, { uid: -2 });
    expect(scan.tokens).toEqual([]);
    expect(scan.skipped.notOwn).toBe(1);
  });

  it("reads a folder that is not there as holding none", async () => {
    expect((await scanTokenFolder(join(scratchDir("gone"), "missing"))).tokens).toEqual([]);
  });

  it("describes a scan with counts and no names or values", () => {
    const line = describeScan({
      tokens: [{ account: "mel@example.com", file: "/x/mel@example.com.token" }],
      skipped: { open: 2, notOwn: 0, notFile: 1 },
    });
    expect(line).toBe(
      "the token folder holds 1 usable token; passed over: 2 readable by others, 1 not a plain file",
    );
  });
});

describe("a folder laid out like a person's real one", () => {
  it("makes only the plain .token files members; backups, .new, .meta, the index and subfolders are ignored", async () => {
    const dir = folderWith({
      "mel@example.com.meta": { text: "{}" },
      "mel@example.com.token": { text: TOKENS.mel },
      "mel@example.com.token.bak-20261115-revoked": { text: TOKENS.shared },
      "shared.token": { text: TOKENS.shared },
      "shared.token.bak-20261126-invalid": { text: TOKENS.mel },
      "shared.token.new": { text: TOKENS.mel },
      "INDEX.md": { text: "index" },
    });
    mkdirSync(join(dir, "backup-20261130-120650"));
    writeFileSync(join(dir, "backup-20261130-120650", "old.token"), TOKENS.shared, { mode: 0o600 });
    const scan = await scanTokenFolder(dir);
    expect(scan.tokens.map((token) => token.account)).toEqual(["mel@example.com", "shared"]);
    expect(scan.skipped).toEqual({ open: 0, notOwn: 0, notFile: 0 });
  });
});

describe("the folder as the launch's token", () => {
  const start = (dir: string, log = vi.fn()) => {
    configureClaudeTokenFolder(dir, { log });
    return log;
  };

  it("answers with the first readable token, in name order, and logs counts only", async () => {
    const log = start(
      folderWith({
        "b-shared.token": { text: `  ${TOKENS.shared}\n` },
        "a-mel.token": { text: TOKENS.mel },
        "c-open.token": { text: TOKENS.mel, mode: 0o666 },
      }),
    );
    expect(await readSetupToken()).toBe(TOKENS.mel);
    expect(log).toHaveBeenCalledTimes(1);
    const said = log.mock.calls.map(String).join("\n");
    expect(said).not.toContain(TOKENS.mel);
    expect(said).not.toContain("a-mel");
  });

  it("moves to the next token when the first holds no token", async () => {
    start(
      folderWith({
        "a.token": { text: "not a token because it has spaces in it" },
        "b.token": { text: TOKENS.shared },
      }),
    );
    expect(await readSetupToken()).toBe(TOKENS.shared);
  });

  it("answers nothing for an empty folder, then finds a token that appears", async () => {
    const dir = folderWith({});
    start(dir);
    expect(await readSetupToken()).toBeUndefined();
    writeFileSync(join(dir, "late.token"), TOKENS.mel, { mode: 0o600 });
    expect(await readSetupToken()).toBe(TOKENS.mel);
  });

  it("yields to a token the person chose in Settings, and to a program", async () => {
    start(folderWith({ "mel.token": { text: TOKENS.mel } }));
    registerAppSetupTokens({ read: async () => TOKENS.shared });
    expect(await readSetupToken()).toBe(TOKENS.shared);
    configureClaudeSetupToken(["/bin/echo", TOKENS.shared]);
    expect(await readSetupToken({ run: async () => TOKENS.shared })).toBe(TOKENS.shared);
  });

  it("never stands in for a pinned account whose token cannot be read", async () => {
    start(folderWith({ "mel.token": { text: TOKENS.mel } }));
    registerAppSetupTokens({ read: async () => undefined, pinned: true });
    expect(await readSetupToken()).toBeUndefined();
  });

  it("serves the folder when no account is kept in Settings", async () => {
    start(folderWith({ "mel.token": { text: TOKENS.mel } }));
    registerAppSetupTokens({ read: async () => undefined });
    expect(await readSetupToken()).toBe(TOKENS.mel);
  });

  it("keeps a folder a settings file named over the default", async () => {
    const named = folderWith({ "mel.token": { text: TOKENS.mel } });
    const home = scratchDir("home");
    mkdirSync(join(home, ".config", "claude-tokens"), { recursive: true });
    writeFileSync(join(home, ".config", "claude-tokens", "other.token"), TOKENS.shared, {
      mode: 0o600,
    });
    configureClaudeTokenFolder(named, { log: vi.fn() });
    adoptDefaultTokenFolder(home, { log: vi.fn() });
    expect(await readSetupToken()).toBe(TOKENS.mel);
  });

  it("reads the default folder in the home when nothing names one", async () => {
    const home = scratchDir("home");
    expect(defaultTokenFolder(home)).toBe(join(home, ".config", "claude-tokens"));
    mkdirSync(defaultTokenFolder(home), { recursive: true });
    writeFileSync(join(defaultTokenFolder(home), "shared.token"), TOKENS.shared, { mode: 0o600 });
    configureClaudeTokenFolder(undefined);
    adoptDefaultTokenFolder(home, { log: vi.fn() });
    expect(await readSetupToken()).toBe(TOKENS.shared);
  });
});
