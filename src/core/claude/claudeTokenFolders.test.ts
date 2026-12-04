import { chmodSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  configureClaudeSetupToken,
  readSetupToken,
  registerSetupTokenPool,
} from "./claudeSetupToken";
import { configureClaudeTokenFolder, configureClaudeTokenPin } from "./claudeTokenFolder";
import { claudeTokenFoldersFor, readTokenPin, TOKEN_PIN_FILE } from "./claudeTokenFolders";
import { configureClaudeTokenPool } from "./claudeTokenPool";

/**
 * Settings → Intelligence's folder of Claude setup tokens: what it shows,
 * what pinning and fixing do, and the guided add against a stand-in client.
 * Every token is a made-up string in a scratch folder; the person's real
 * folder is never read.
 */

const MEL = "sk-ant-oat01-folders-mel-not-a-real-token-1111111111";
const SHARED = "sk-ant-oat01-folders-shared-not-a-real-token-2222222222";
const NEW = "sk-ant-oat01-folders-new-not-a-real-token-3333333333";

function setup(files: Record<string, { text: string; mode?: number }> = {}) {
  const folder = scratchDir("token-folders");
  const data = scratchDir("token-folders-data");
  for (const [name, { text, mode }] of Object.entries(files)) {
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), mode ?? 0o600);
  }
  configureClaudeTokenFolder(folder);
  return { folder, data };
}

afterEach(() => {
  configureClaudeTokenFolder(undefined);
  configureClaudeTokenPin(undefined);
  registerSetupTokenPool(undefined);
  configureClaudeSetupToken(undefined);
  configureClaudeTokenPool(undefined);
});

describe("the view of the folder", () => {
  it("lists each token by account with a digest, marks the one in use, and never carries a value", async () => {
    const { data } = setup({ "mel.token": { text: MEL }, "shared.token": { text: SHARED } });
    const view = await claudeTokenFoldersFor({ dir: data, env: {} }).view();
    expect(view.route).toBe("folder");
    expect(view.exists).toBe(true);
    expect(view.tokens.map((t) => [t.account, t.health, t.inUse])).toEqual([
      ["mel", "usable", true],
      ["shared", "usable", false],
    ]);
    expect(view.tokens[0]?.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(view.tokens[0]?.digest).not.toBe(view.tokens[1]?.digest);
    const text = JSON.stringify(view);
    expect(text).not.toContain(MEL);
    expect(text).not.toContain(SHARED);
    expect(text).not.toContain("not-a-real-token");
  });

  it("says each passed-over file's plain reason", async () => {
    const { folder, data } = setup({
      "ok.token": { text: MEL },
      "open.token": { text: SHARED, mode: 0o644 },
      "target.txt": { text: SHARED },
      ".hidden.token": { text: SHARED },
      "old.token.bak": { text: SHARED },
    });
    symlinkSync(join(folder, "target.txt"), join(folder, "linked.token"));
    const view = await claudeTokenFoldersFor({ dir: data, env: {} }).view();
    const reasons = Object.fromEntries(view.passedOver.map((f) => [f.name, f.reason]));
    expect(reasons).toMatchObject({
      "open.token": "open",
      "linked.token": "link",
      ".hidden.token": "bad-name",
    });
    expect(view.passedOver.some((f) => f.name === "old.token.bak")).toBe(false);
    expect(view.passedOver.find((f) => f.name === "open.token")?.fixable).toBe(true);
    expect(view.passedOver.find((f) => f.name === "linked.token")?.fixable).toBe(false);
  });

  it("says the launch would sign in another way when no token is usable, and when a terminal token is set", async () => {
    const { data } = setup({ "empty.token": { text: "nonsense" } });
    const view = await claudeTokenFoldersFor({
      dir: data,
      env: { CLAUDE_CODE_OAUTH_TOKEN: NEW },
    }).view();
    expect(view.route).toBe("sign-in");
    expect(view.tokens[0]?.health).toBe("unusable");
    expect(view.terminalTokenSet).toBe(true);
    expect(JSON.stringify(view)).not.toContain(NEW);
  });

  it("says a token program in the run settings comes first", async () => {
    const { data } = setup({ "mel.token": { text: MEL } });
    configureClaudeSetupToken(["/bin/echo", NEW]);
    const view = await claudeTokenFoldersFor({ dir: data, env: {} }).view();
    expect(view.route).toBe("run-settings");
    expect(view.tokens.some((t) => t.inUse)).toBe(false);
  });

  it("reads a folder that is not there as empty", async () => {
    const data = scratchDir("token-folders-data");
    configureClaudeTokenFolder(join(scratchDir("gone"), "missing"));
    const view = await claudeTokenFoldersFor({ dir: data, env: {} }).view();
    expect(view.exists).toBe(false);
    expect(view.tokens).toEqual([]);
    expect(view.folderSource).toBe("run-settings");
  });
});

describe("pinning an account", () => {
  it("makes the pinned account the one in use, keeps it across a restart, and clears it", async () => {
    const { data } = setup({ "mel.token": { text: MEL }, "shared.token": { text: SHARED } });
    const folders = claudeTokenFoldersFor({ dir: data, env: {} });
    const pinned = await folders.change({ kind: "pin", account: "shared" });
    expect(pinned.refused).toBe(false);
    expect(pinned.view.tokens.find((t) => t.inUse)?.account).toBe("shared");
    expect(pinned.view.pinned).toBe("shared");
    expect(readTokenPin(data)).toBe("shared");
    expect(await readSetupToken()).toBe(SHARED);

    configureClaudeTokenPin(undefined);
    const restarted = claudeTokenFoldersFor({ dir: data, env: {} });
    expect((await restarted.view()).tokens.find((t) => t.inUse)?.account).toBe("shared");

    const cleared = await restarted.change({ kind: "pin", account: null });
    expect(cleared.view.pinned).toBeUndefined();
    expect(cleared.view.tokens.find((t) => t.inUse)?.account).toBe("mel");
    expect(readFileSync(join(data, TOKEN_PIN_FILE), "utf8")).not.toContain("shared");
  });

  it("refuses an account the folder does not hold, and keeps the pin file free of tokens", async () => {
    const { data } = setup({ "mel.token": { text: MEL } });
    const folders = claudeTokenFoldersFor({ dir: data, env: {} });
    const answer = await folders.change({ kind: "pin", account: "ghost" });
    expect(answer.refused).toBe(true);
    expect(readTokenPin(data)).toBeUndefined();
    await folders.change({ kind: "pin", account: "mel" });
    expect(readFileSync(join(data, TOKEN_PIN_FILE), "utf8")).not.toContain(MEL);
  });

  it("warns when the pinned token is not usable and another serves", async () => {
    const { data } = setup({ "mel.token": { text: MEL }, "broken.token": { text: "nonsense" } });
    const folders = claudeTokenFoldersFor({ dir: data, env: {} });
    await folders.change({ kind: "pin", account: "broken" });
    const view = await folders.view();
    expect(view.pinnedUnusable).toBe(true);
    expect(view.tokens.find((t) => t.inUse)?.account).toBe("mel");
  });
});

describe("making an open token file private", () => {
  it("sets the mode to the owner's alone, only for a file passed over as open", async () => {
    const { folder, data } = setup({
      "open.token": { text: MEL, mode: 0o644 },
      "target.txt": { text: SHARED, mode: 0o644 },
    });
    symlinkSync(join(folder, "target.txt"), join(folder, "linked.token"));
    const folders = claudeTokenFoldersFor({ dir: data, env: {} });
    expect((await folders.change({ kind: "fix", name: "linked.token" })).refused).toBe(true);
    expect(statSync(join(folder, "target.txt")).mode & 0o777).toBe(0o644);
    expect((await folders.change({ kind: "fix", name: "../escape.token" })).refused).toBe(true);

    const fixed = await folders.change({ kind: "fix", name: "open.token" });
    expect(fixed.refused).toBe(false);
    expect(statSync(join(folder, "open.token")).mode & 0o777).toBe(0o600);
    expect(fixed.view.tokens.map((t) => t.account)).toEqual(["open"]);
    expect(fixed.view.passedOver.some((f) => f.name === "open.token")).toBe(false);
  });
});

describe("the guided add", () => {
  function fake(token: string, opts: { hold?: boolean } = {}) {
    return {
      claude: async () => "/fake/claude",
      platform: "darwin" as const,
      source: ({ signal }: { signal: AbortSignal }) => ({
        mint: ({ onUrl }: { onUrl: (url: string) => void }) =>
          new Promise<string>((resolve, reject) => {
            onUrl("https://claude.example/sign-in?x=1");
            signal.addEventListener("abort", () => reject(new Error("aborted")));
            if (!opts.hold) resolve(token);
          }),
      }),
    };
  }

  it("shows the address, keeps the token at mode 600, and offers the new account at once", async () => {
    const { folder, data } = setup({ "mel.token": { text: MEL } });
    const folders = claudeTokenFoldersFor({ dir: data, env: {}, mint: fake(NEW) });
    const started = await folders.mint({ kind: "start", account: "new", replace: false });
    const id = started.mint?.id ?? "";
    expect(id).not.toBe("");
    await expectDone(folders, id);
    expect(statSync(join(folder, "new.token")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(folder, "new.token"), "utf8").trim()).toBe(NEW);
    const view = await folders.view();
    expect(view.tokens.map((t) => t.account)).toEqual(["mel", "new"]);
    expect(JSON.stringify(view)).not.toContain(NEW);
  });

  it("never puts the token in the job's state", async () => {
    const { data } = setup();
    const folders = claudeTokenFoldersFor({ dir: data, env: {}, mint: fake(NEW) });
    const started = await folders.mint({ kind: "start", account: "new", replace: false });
    const done = await expectDone(folders, started.mint?.id ?? "");
    expect(JSON.stringify(done)).not.toContain(NEW);
    expect(done.mint?.url).toBe("https://claude.example/sign-in?x=1");
    expect(done.mint?.digest).toMatch(/^[0-9a-f]{16}$/);
  });

  it("refuses a bad name, an account already there, and a second add at once", async () => {
    const { data } = setup({ "mel.token": { text: MEL } });
    const folders = claudeTokenFoldersFor({ dir: data, env: {}, mint: fake(NEW, { hold: true }) });
    expect(
      (await folders.mint({ kind: "start", account: "../x", replace: false })).mint?.problem,
    ).toBe("name");
    expect(
      (await folders.mint({ kind: "start", account: "mel", replace: false })).mint?.problem,
    ).toBe("exists");
    const first = await folders.mint({ kind: "start", account: "one", replace: false });
    expect(first.mint?.state).not.toBe("failed");
    expect(
      (await folders.mint({ kind: "start", account: "two", replace: false })).mint?.problem,
    ).toBe("busy");
    const cancelled = await folders.mint({ kind: "cancel", id: first.mint?.id ?? "" });
    expect(cancelled.mint).toBeDefined();
    await vi_waitFor(async () => {
      const poll = await folders.mint({ kind: "poll", id: first.mint?.id ?? "" });
      expect(poll.mint?.state).toBe("failed");
      expect(poll.mint?.problem).toBe("cancelled");
    });
  });

  it("replaces an existing token only when asked to", async () => {
    const { folder, data } = setup({ "mel.token": { text: MEL } });
    const folders = claudeTokenFoldersFor({ dir: data, env: {}, mint: fake(NEW) });
    const started = await folders.mint({ kind: "start", account: "mel", replace: true });
    await expectDone(folders, started.mint?.id ?? "");
    expect(readFileSync(join(folder, "mel.token"), "utf8").trim()).toBe(NEW);
  });

  it("says there is no client when none is installed", async () => {
    const { data } = setup();
    const folders = claudeTokenFoldersFor({
      dir: data,
      env: {},
      mint: { claude: async () => undefined, platform: "darwin" },
    });
    expect((await folders.view()).canAdd).toBe(false);
    expect(
      (await folders.mint({ kind: "start", account: "x", replace: false })).mint?.problem,
    ).toBe("no-client");
  });
});

async function vi_waitFor(check: () => Promise<void>): Promise<void> {
  const { vi } = await import("vitest");
  await vi.waitFor(check, { timeout: 5000, interval: 20 });
}

async function expectDone(folders: ReturnType<typeof claudeTokenFoldersFor>, id: string) {
  let last: Awaited<ReturnType<typeof folders.mint>> | undefined;
  await vi_waitFor(async () => {
    last = await folders.mint({ kind: "poll", id });
    expect(last.mint?.state).toBe("done");
  });
  return last as Awaited<ReturnType<typeof folders.mint>>;
}
