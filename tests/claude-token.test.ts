import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Io, main } from "../scripts/claude-token.ts";
import {
  addToken,
  checkHost,
  checkPickup,
  listFolder,
  type RunSsh,
  sendToken,
} from "../scripts/setup-token-folder.ts";
import { tokenDigest } from "../scripts/setup-token-mint.ts";
import { scanTokenFolder } from "../src/core/claude/claudeTokenFolder";

// Made-up tokens with the shape the client prints; they are no one's.
const TOKEN = "sk-ant-oat01-FAKE0123456789abcdefghijklmnopqrstuvwxyzABCDEFG_-xyz";
const OTHER = "sk-ant-oat01-OTHER123456789abcdefghijklmnopqrstuvwxyzABCDEFG_-abc";

let root: string;
let folder: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "claude-token-test-"));
  folder = join(root, "tokens");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function io(stdin: string, extra: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const api: Io = {
    stdin: async () => stdin,
    stdinIsTerminal: () => false,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    appRunning: async () => true,
    home: join(root, "home"),
    ...extra,
  };
  return { api, out, err, all: () => [...out, ...err].join("\n") };
}

describe("adding a token", () => {
  it("writes <account>.token at mode 600 in a folder of mode 700 and prints only a fingerprint", async () => {
    const t = io(`${TOKEN}\n`);
    expect(await main(["add", "work", "--folder", folder], t.api)).toBe(0);
    expect((await stat(join(folder, "work.token"))).mode & 0o777).toBe(0o600);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect(await readFile(join(folder, "work.token"), "utf8")).toBe(`${TOKEN}\n`);
    expect(t.all()).toContain(tokenDigest(TOKEN));
    expect(t.all()).not.toContain(TOKEN);
    expect(t.all()).toContain("added");
  });

  it("says replaced, then unchanged, and leaves no staging file", async () => {
    await addToken(folder, "work", TOKEN);
    expect((await addToken(folder, "work", OTHER)).change).toBe("replaced");
    expect((await addToken(folder, "work", OTHER)).change).toBe("unchanged");
    const names = await (await import("node:fs/promises")).readdir(folder);
    expect(names).toEqual(["work.token"]);
  });

  it("fixes an unchanged file that was open to others", async () => {
    await addToken(folder, "work", TOKEN);
    await chmod(join(folder, "work.token"), 0o644);
    expect((await addToken(folder, "work", TOKEN)).change).toBe("unchanged");
    expect((await stat(join(folder, "work.token"))).mode & 0o777).toBe(0o600);
  });

  it("refuses a bad account name, a value that is not a token and more than one word, writing nothing and showing nothing", async () => {
    for (const [args, input] of [
      [["add", "../evil"], TOKEN],
      [["add", ".hidden"], TOKEN],
      [["add", "work"], "hunter2"],
      [["add", "work"], `${TOKEN} extra`],
      [["add", "work"], ""],
    ] as const) {
      const t = io(input);
      expect(await main([...args, "--folder", folder], t.api)).toBe(1);
      expect(t.all()).not.toContain(TOKEN);
      expect(t.all()).not.toContain("hunter2");
    }
    await expect(stat(join(folder, "work.token"))).rejects.toThrow();
  });

  it("reads a file with --file, and refuses to wait on a terminal", async () => {
    const source = join(root, "in.txt");
    await writeFile(source, `${TOKEN}\n`, { mode: 0o600 });
    expect(await main(["add", "work", "--file", source, "--folder", folder], io("").api)).toBe(0);
    const t = io("", { stdinIsTerminal: () => true });
    expect(await main(["add", "again", "--folder", folder], t.api)).toBe(1);
    expect(t.all()).toContain("standard input");
  });

  it("takes no token as an argument", async () => {
    const t = io("");
    expect(await main(["add", "work", TOKEN, "--folder", folder], t.api)).toBe(2);
    expect(t.all()).not.toContain(TOKEN);
  });
});

describe("listing, checking and removing", () => {
  it("lists every file the app would read with the same verdict the app's scan gives", async () => {
    await addToken(folder, "a", TOKEN);
    await addToken(folder, "b", OTHER);
    await writeFile(join(folder, "open.token"), `${TOKEN}\n`, { mode: 0o600 });
    await chmod(join(folder, "open.token"), 0o644);
    await writeFile(join(folder, "junk.token"), "not a token\n", { mode: 0o600 });
    await symlink(join(folder, "a.token"), join(folder, "link.token"));
    await writeFile(join(folder, "old.token.bak"), `${TOKEN}\n`, { mode: 0o600 });
    await writeFile(join(folder, ".hidden.token"), `${TOKEN}\n`, { mode: 0o600 });

    const ours = await listFolder(folder);
    const theirs = await scanTokenFolder(folder);
    // What the app takes into the pool is what this command calls usable (the app checks a value only on a pick).
    const usable = ours.filter((entry) => entry.usable).map((entry) => entry.account);
    expect(usable).toEqual(["a", "b"]);
    expect(theirs.tokens.map((entry) => entry.account)).toEqual(["a", "b", "junk"]);
    // Everything the app passes over, this command passes over too.
    const passed = theirs.passed
      .filter((file) => file.reason !== "bad-name")
      .map((file) => file.name.replace(/\.token$/, ""));
    for (const account of passed) expect(usable).not.toContain(account);
    expect(ours.find((entry) => entry.account === "junk")?.problem).toBe("it holds no setup token");
  });

  it("prints fingerprints and never a value", async () => {
    await addToken(folder, "a", TOKEN);
    const t = io("");
    expect(await main(["list", "--folder", folder], t.api)).toBe(0);
    expect(t.all()).toContain(tokenDigest(TOKEN));
    expect(t.all()).not.toContain(TOKEN);
  });

  it("checks pickup: yes for a usable token in the default folder, no for an open one", async () => {
    const home = join(root, "home");
    const def = join(home, ".config", "claude-tokens");
    await addToken(def, "work", TOKEN);
    expect(
      (await checkPickup(def, "work", { home, appRunning: async () => true })).willPickUp,
    ).toBe(true);
    await chmod(join(def, "work.token"), 0o644);
    const open = await checkPickup(def, "work", { home });
    expect(open.willPickUp).toBe(false);
    expect(open.lines.join("\n")).toContain("readable by others");
    expect((await checkPickup(def, "none", { home })).willPickUp).toBe(false);
  });

  it("checks pickup: no when a run's settings name a pool, or a folder other than the default", async () => {
    const home = join(root, "home");
    const def = join(home, ".config", "claude-tokens");
    await addToken(def, "work", TOKEN);
    await mkdir(join(home, ".infinitary-setup"), { recursive: true });
    await writeFile(
      join(home, ".infinitary-setup", "run-settings.json"),
      JSON.stringify({ claudeTokenPool: { tokens: [] } }),
    );
    const pooled = await checkPickup(def, "work", { home });
    expect(pooled.willPickUp).toBe(false);
    expect(pooled.lines.join("\n")).toContain("claudeTokenPool");
    await addToken(folder, "work", TOKEN);
    expect((await checkPickup(folder, "work", { home })).willPickUp).toBe(false);
  });

  it("removes only the named token file", async () => {
    await addToken(folder, "a", TOKEN);
    await addToken(folder, "b", OTHER);
    expect(await main(["remove", "a", "--folder", folder], io("").api)).toBe(0);
    expect((await listFolder(folder)).map((entry) => entry.account)).toEqual(["b"]);
    expect(await main(["remove", "a", "--folder", folder], io("").api)).toBe(1);
    expect(await main(["remove", "../b", "--folder", folder], io("").api)).toBe(1);
    expect((await listFolder(folder)).map((entry) => entry.account)).toEqual(["b"]);
  });
});

describe("sending to another computer", () => {
  it("reports an ssh failure without showing the value", async () => {
    const result = await sendToken("mini", "work", TOKEN, {
      run: async () => ({ code: 255, stdout: "", stderr: "denied" }),
    });
    expect(result.ok).toBe(false);
    expect(result.lines.join("\n")).not.toContain(TOKEN);
  });
  it("refuses a host that is an option, and a relative remote folder", async () => {
    expect(() => checkHost("-oProxyCommand=evil")).toThrow();
    expect(() => checkHost("a b")).toThrow();
    expect(() => checkHost("user@mini.tail1234.ts.net")).not.toThrow();
    await expect(sendToken("mini", "work", TOKEN, { remoteFolder: "relative" })).rejects.toThrow();
  });
  it("sends one account or --all from the command, to each host, exiting 1 if any fails", async () => {
    await addToken(folder, "a", TOKEN);
    await addToken(folder, "b", OTHER);
    const calls: string[] = [];
    const ssh: RunSsh = async (args, stdin) => {
      calls.push(`${args.includes("good") ? "good" : "bad"}:${stdin.split("\n")[0]}`);
      return args.includes("good")
        ? { code: 0, stdout: "WROTE\nMODE 600\nFOLDER /x\nSTOPPED\n", stderr: "" }
        : { code: 255, stdout: "", stderr: "" };
    };
    const ok = io("", { ssh });
    expect(await main(["send", "--all", "--to", "good", "--folder", folder], ok.api)).toBe(0);
    expect(calls).toEqual(["good:a", "good:b"]);
    const mixed = io("", { ssh });
    expect(
      await main(["send", "a", "--to", "good", "--to", "bad", "--folder", folder], mixed.api),
    ).toBe(1);
    expect(`${ok.all()}${mixed.all()}`).not.toContain(TOKEN);
    expect(await main(["send", "a", "--folder", folder], io("", { ssh }).api)).toBe(2);
    expect(
      await main(["send", "nope", "--to", "good", "--folder", folder], io("", { ssh }).api),
    ).toBe(1);
  });
});
