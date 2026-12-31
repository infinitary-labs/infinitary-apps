import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installClaudePlugin } from "../../../tests/helpers/claudePluginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claudeProjectResources } from "./claudeProjectResources";

// The brief's two fake accounts: A on Home and B on a Claude Code folder. A
// conversation reads the set of its own account, so a switch from B to A, or a
// change of B's folder, is what the next attach of the conversation reads.
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
let kept: Record<string, string | undefined> = {};

beforeEach(() => {
  kept = {
    NoDefaultCurrentDirectoryInExePath: process.env.NoDefaultCurrentDirectoryInExePath,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
});
afterEach(() => {
  for (const [name, value] of Object.entries(kept)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function attach(home: string, folder: string | undefined, personal = true) {
  // Home's own settings live in `~/.claude`, which the client library finds by this variable.
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  const staged = scratchDir("infinitary-personal-source-staged-");
  const { project, personalDigests } = await claudeProjectResources(
    {
      cwd: scratchDir("infinitary-personal-source-cwd-"),
      personalResources: personal,
      ...(folder !== undefined ? { personalSource: () => folder } : {}),
    },
    home,
    staged,
    () => undefined,
  );
  return { text: project.personalInstructions ?? "", personalDigests, project, staged };
}

it("serves a conversation the set of its account's source, and a switch back the other set", async () => {
  const home = scratchDir("infinitary-personal-source-home-");
  put(join(home, "AGENTS.md"), "Home agents rules.");
  put(join(home, ".claude", "CLAUDE.md"), "Home claude memory.");
  const folder = join(home, ".claude-work");
  put(join(folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\nOps rules.");
  put(join(folder, ".credentials.json"), "SECRET-LOGIN-TOKEN");

  const b = await attach(home, folder);
  expect(b.text).toContain("Ops rules.");
  expect(b.text).toContain("Home claude memory.");
  expect(b.text).not.toContain("Home agents rules.");
  expect(b.text).not.toContain("SECRET-LOGIN-TOKEN");

  const a = await attach(home, undefined);
  expect(a.text).toContain("Home agents rules.");
  expect(a.text).not.toContain("Ops rules.");
  expect(a.personalDigests?.instructions).not.toBe(b.personalDigests?.instructions);

  put(join(folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\nOps rules, changed.");
  const changed = await attach(home, folder);
  expect(changed.personalDigests?.instructions).not.toBe(b.personalDigests?.instructions);
});

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );

/** A folder with a plugin turned on in its own settings, which carry hooks of their own too. */
function folderWithPlugin() {
  const home = scratchDir("infinitary-personal-source-plugin-home-");
  const folder = join(home, ".claude-work");
  put(join(folder, "CLAUDE.md"), "Ops rules.");
  const plugin = installClaudePlugin(home, { name: "ops-plugin", folder });
  put(
    join(folder, "settings.json"),
    JSON.stringify({
      enabledPlugins: { [plugin.id]: true },
      hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "echo competing" }] }] },
    }),
  );
  return { home, folder, plugin };
}

it("serves a plugin the folder's settings turn on, and none the organization's policy there turns off", async () => {
  const { home, folder } = folderWithPlugin();
  expect((await attach(home, folder)).project.pluginSkillsPlugins).toHaveLength(1);

  const { home: managed, folder: managedFolder, plugin } = folderWithPlugin();
  put(
    join(managedFolder, "remote-settings.json"),
    JSON.stringify({ enabledPlugins: { [plugin.id]: false } }),
  );
  expect((await attach(managed, managedFolder)).project.pluginSkillsPlugins).toBeUndefined();
});

it("serves none of a folder's hooks, its settings' or its plugin's", async () => {
  const { home, folder } = folderWithPlugin();
  const { project, staged } = await attach(home, folder);
  expect(project.pluginSkillsPlugins).toHaveLength(1);
  expect(project.skillHooks).toBeFalsy();
  // The app's own tools plugin brings its hooks; the account's files bring none.
  const names = filesUnder(staged)
    .map((path) => path.slice(staged.length))
    .filter((path) => !path.startsWith("/tools-plugin/"));
  expect(names.length).toBeGreaterThan(0);
  expect(names.filter((path) => /hooks|settings\.json/.test(path))).toEqual([]);
  expect(JSON.stringify(project)).not.toContain("competing");
});

it("reads nothing of a folder while the global instructions switch is off", async () => {
  const { home, folder } = folderWithPlugin();
  const { project, personalDigests } = await attach(home, folder, false);
  expect(project.personalInstructions).toBeUndefined();
  expect(project.personalSkillsPlugin).toBeUndefined();
  expect(project.pluginSkillsPlugins).toBeUndefined();
  expect(personalDigests).toBeUndefined();
});
