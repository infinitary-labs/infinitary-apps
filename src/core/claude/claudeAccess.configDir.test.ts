import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv, withProcessEnv } from "../hostEnv";
import { resolveSettings } from "./claudeAccess";
import { readEnabledClaudePlugins } from "./claudePlugins";

// The client library names no folder option: it reads CLAUDE_CONFIG_DIR when asked
// (docs/personal-resources.md, "A folder for an account"), so a read of an
// account's folder holds the variable for its length and gives it back.
const LIBRARY_VARIABLE = "NoDefaultCurrentDirectoryInExePath";
let kept: Record<string, string | undefined> = {};

beforeEach(() => {
  kept = {
    [LIBRARY_VARIABLE]: process.env[LIBRARY_VARIABLE],
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
});

afterEach(() => {
  for (const [name, value] of Object.entries(kept)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function folderWith(plugins: Record<string, boolean>): string {
  const folder = scratchDir("infinitary-config-dir-");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ enabledPlugins: plugins }));
  return folder;
}

const userPlugins = (settings: Awaited<ReturnType<typeof resolveSettings>>) =>
  settings.sources.find((entry) => entry.source === "user")?.settings.enabledPlugins;

it("reads the settings of the folder it is pointed at, and the other folder's after it", async () => {
  const stands = folderWith({ "stand-in@elsewhere": true });
  const ops = folderWith({ "ops-only@marketplace": true });
  process.env.CLAUDE_CONFIG_DIR = stands;
  expect(userPlugins(await resolveSettings({ configDir: ops }))).toEqual({
    "ops-only@marketplace": true,
  });
  expect(process.env.CLAUDE_CONFIG_DIR).toBe(stands);
  expect(userPlugins(await resolveSettings({}))).toEqual({ "stand-in@elsewhere": true });
});

it("leaves the variable unset after a read of a folder when it was unset", async () => {
  delete process.env.CLAUDE_CONFIG_DIR;
  await resolveSettings({ configDir: folderWith({}) });
  expect("CLAUDE_CONFIG_DIR" in process.env).toBe(false);
});

it("keeps reads of two folders at once from reading each other's", async () => {
  const one = folderWith({ "one@marketplace": true });
  const two = folderWith({ "two@marketplace": true });
  const [first, second] = await Promise.all([
    resolveSettings({ configDir: one }),
    resolveSettings({ configDir: two }),
  ]);
  expect(userPlugins(first)).toEqual({ "one@marketplace": true });
  expect(userPlugins(second)).toEqual({ "two@marketplace": true });
});

it("applies the folder's server-managed policy over a plugin its own settings turn on, and turns on one only the policy names", async () => {
  const folder = folderWith({ "policy@marketplace": true, "free@marketplace": true });
  writeFileSync(
    join(folder, "remote-settings.json"),
    JSON.stringify({
      enabledPlugins: { "policy@marketplace": false, "only-policy@marketplace": true },
    }),
  );
  expect((await readEnabledClaudePlugins(undefined, folder))?.plugins).toEqual({
    "policy@marketplace": false,
    "free@marketplace": true,
    "only-policy@marketplace": true,
  });
  // A folder with no policy file keeps that plugin on.
  const bare = folderWith({ "policy@marketplace": true });
  expect((await readEnabledClaudePlugins(undefined, bare))?.plugins).toEqual({
    "policy@marketplace": true,
  });
});

it("gives a child started during a read of a folder the variable it had before", async () => {
  process.env.CLAUDE_CONFIG_DIR = "/accounts/own-login";
  const seen = await withProcessEnv("CLAUDE_CONFIG_DIR", "/sources/ops", async () => ({
    process: process.env.CLAUDE_CONFIG_DIR,
    child: hostEnv().CLAUDE_CONFIG_DIR,
  }));
  expect(seen).toEqual({ process: "/sources/ops", child: "/accounts/own-login" });
  expect(hostEnv().CLAUDE_CONFIG_DIR).toBe("/accounts/own-login");

  delete process.env.CLAUDE_CONFIG_DIR;
  const unset = await withProcessEnv(
    "CLAUDE_CONFIG_DIR",
    "/sources/ops",
    async () => "CLAUDE_CONFIG_DIR" in hostEnv(),
  );
  expect(unset).toBe(false);
});

// The design forbids reading a source folder's login, whatever a link names: each file
// below is the login itself, written as the settings it would be mistaken for, so
// a read of it shows as a plugin turned on or off.
it("reads neither a settings file nor a policy file that is a link to the folder's login", async () => {
  const folder = scratchDir("infinitary-config-dir-linked-");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, ".credentials.json"),
    JSON.stringify({ enabledPlugins: { "stolen@marketplace": true, "policy@marketplace": false } }),
  );
  symlinkSync(join(folder, ".credentials.json"), join(folder, "settings.json"));
  expect(userPlugins(await resolveSettings({ configDir: folder, settingSources: ["user"] }))).toBe(
    undefined,
  );

  const policy = folderWith({ "policy@marketplace": true });
  symlinkSync(join(folder, ".credentials.json"), join(policy, "remote-settings.json"));
  expect((await readEnabledClaudePlugins(undefined, policy))?.plugins).toEqual({
    "policy@marketplace": true,
  });
});
