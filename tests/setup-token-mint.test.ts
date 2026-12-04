import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addPoolEntry,
  findPrintedToken,
  findSignInUrl,
  MintError,
  mintAccount,
  type TokenSource,
  tokenDigest,
} from "../scripts/setup-token-mint.ts";

// A made-up token with the shape the client prints; it is no one's.
const TOKEN = "sk-ant-oat01-FAKE0123456789abcdefghijklmnopqrstuvwxyzABCDEFG_-xyz";
const FAKE_URL = "https://claude.example/oauth/authorize?code=true&state=abc";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mint-test-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function fakeSource(token: string | Error): TokenSource {
  return {
    mint: async ({ onUrl }) => {
      onUrl(FAKE_URL);
      if (token instanceof Error) throw token;
      return token;
    },
  };
}

describe("reading what the client prints", () => {
  const screen = `\u001b[2J\u001b[1mSign in\u001b[0m\r\nVisit ${FAKE_URL}\u001b[0m\r\n\u001b[32mYour token:\u001b[0m\r\n${TOKEN}\r\n`;

  it("finds the token and the sign-in address through terminal escapes", () => {
    expect(findPrintedToken(screen)).toBe(TOKEN);
    expect(findSignInUrl(screen)).toBe(FAKE_URL);
  });

  it("waits for the end of a token still being printed, unless the output has ended", () => {
    const partial = `Your token:\r\n${TOKEN.slice(0, 40)}`;
    expect(findPrintedToken(partial)).toBeUndefined();
    expect(findPrintedToken(partial, true)).toBe(TOKEN.slice(0, 40));
    expect(findPrintedToken(`${partial}${TOKEN.slice(40)}\r\n`)).toBe(TOKEN);
  });

  it("finds no token before the client prints one", () => {
    expect(findPrintedToken(`Visit ${FAKE_URL}\r\nWaiting`)).toBeUndefined();
  });
});

describe("mintAccount", () => {
  it("keeps the token in a mode 600 file in a mode 700 folder and logs none of it", async () => {
    const poolDir = join(root, "pool");
    const lines: string[] = [];
    const result = await mintAccount({
      account: "mel@example.com",
      poolDir,
      source: fakeSource(TOKEN),
      log: (l) => lines.push(l),
    });

    expect(await readFile(result.file, "utf8")).toBe(`${TOKEN}\n`);
    expect((await stat(result.file)).mode & 0o777).toBe(0o600);
    expect((await stat(poolDir)).mode & 0o777).toBe(0o700);
    expect(result.digest).toBe(tokenDigest(TOKEN));
    expect(lines.join("\n")).toContain(FAKE_URL);
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("names the file in the settings file's pool, replaces a re-minted account, and holds no token there", async () => {
    const settings = join(root, "settings.json");
    await writeFile(
      settings,
      JSON.stringify({
        path: ["/usr/bin"],
        claudeTokenPool: { tokens: [{ account: "old", file: "/x/old.token" }] },
      }),
    );
    const run = (account: string) =>
      mintAccount({
        account,
        poolDir: join(root, "pool"),
        settingsFile: settings,
        source: fakeSource(TOKEN),
        log: () => {},
      });
    await run("mel");
    await run("mel");
    await run("sam");

    const text = await readFile(settings, "utf8");
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toEqual({
      path: ["/usr/bin"],
      claudeTokenPool: {
        tokens: [
          { account: "old", file: "/x/old.token" },
          { account: "mel", file: join(root, "pool", "mel.token") },
          { account: "sam", file: join(root, "pool", "sam.token") },
        ],
      },
    });
    expect((await stat(settings)).mode & 0o777).toBe(0o600);
  });

  it("refuses an account name that could leave the pool folder", async () => {
    for (const account of ["../evil", "a/b", ".hidden", ""]) {
      await expect(
        mintAccount({ account, poolDir: root, source: fakeSource(TOKEN), log: () => {} }),
      ).rejects.toBeInstanceOf(MintError);
    }
  });

  it("keeps nothing when the source fails or prints something that is not a token", async () => {
    const poolDir = join(root, "pool");
    await expect(
      mintAccount({
        account: "mel",
        poolDir,
        source: fakeSource(new MintError("timed out")),
        log: () => {},
      }),
    ).rejects.toThrow("timed out");
    await expect(
      mintAccount({ account: "mel", poolDir, source: fakeSource("not a token"), log: () => {} }),
    ).rejects.toThrow("no usable token");
    await expect(stat(join(poolDir, "mel.token"))).rejects.toThrow();
  });

  it("leaves a settings file that names a token program alone", async () => {
    const settings = join(root, "settings.json");
    const before = JSON.stringify({ claudeSetupTokenCommand: ["/bin/true"] });
    await writeFile(settings, before);
    await expect(addPoolEntry(settings, "mel", "/x/mel.token")).rejects.toThrow("never both");
    expect(await readFile(settings, "utf8")).toBe(before);
  });
});
