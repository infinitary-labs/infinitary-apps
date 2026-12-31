import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installClaudePlugin } from "../../../tests/helpers/claudePluginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HomePersonalSet, HomePersonalSources } from "./homePersonalSet";
import { sourceKey } from "./personalFolder";

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/**
 * A version for each source (docs/personal-resources.md, "A folder for an
 * account"): the home keeps the newest version of every folder an account
 * reads, apart from Home's own, in the settings under the folder's key.
 */
function world() {
  const home = scratchDir("infinitary-sources-home-");
  put(join(home, "AGENTS.md"), "Home agents rules.");
  const folder = join(scratchDir("infinitary-sources-folder-"), ".claude-work");
  put(join(folder, "CLAUDE.md"), "Ops rules.");
  put(join(folder, ".credentials.json"), "SECRET-LOGIN-TOKEN");
  const saved = new Map<string, { version: string; since: number }>();
  let clock = 100;
  const sources = new HomePersonalSources({
    enabled: () => true,
    saved: {
      get: (key) => saved.get(key),
      set: (key, seen) => saved.set(key, seen),
    },
    now: () => clock,
    home,
    plugins: async () => ({ plugins: {}, skillsDir: true }),
  });
  const homeSet = new HomePersonalSet({
    enabled: () => true,
    saved: { get: () => undefined, set: () => {} },
    now: () => clock,
    home,
    plugins: async () => ({ plugins: {}, skillsDir: true }),
  });
  return { home, folder, saved, sources, homeSet, tick: (to: number) => (clock = to) };
}

describe("the home's set for an account's folder", () => {
  it("has a version of its own, other than Home's, saved under the folder's key", async () => {
    const { folder, saved, sources, homeSet } = world();
    const own = (await sources.of(folder).current()).version;
    const home = (await homeSet.current()).version;
    expect(own.version).not.toBe(home.version);
    expect(saved.get(sourceKey(folder))).toEqual({ version: own.version, since: 100 });
  });

  it("moves with the folder's files and keeps its time while they stay", async () => {
    const { folder, saved, sources, tick } = world();
    const first = (await sources.of(folder).current()).version;
    tick(200);
    expect((await sources.of(folder).current()).version).toEqual(first);
    put(join(folder, "CLAUDE.md"), "Ops rules, changed.");
    const changed = (await sources.of(folder).current()).version;
    expect(changed.version).not.toBe(first.version);
    expect(changed.since).toBe(200);
    expect(saved.get(sourceKey(folder))?.version).toBe(changed.version);
  });

  it("sends a set that never holds the folder's login or Home's own files", async () => {
    const { folder, sources } = world();
    const { files } = await sources.of(folder).read();
    const paths = files.map((file) => file.path);
    expect(paths).toContain(".claude/CLAUDE.md");
    expect(paths.some((path) => path.includes(".credentials.json"))).toBe(false);
    expect(files.some((file) => file.data.includes("SECRET-LOGIN-TOKEN"))).toBe(false);
    expect(files.some((file) => file.data.includes("Home agents rules."))).toBe(false);
  });

  it("answers the same set again for the same folder", () => {
    const { folder, sources } = world();
    expect(sources.of(folder)).toBe(sources.of(folder));
  });
});

describe("the version of a folder with a plugin its settings turn on", () => {
  // Importing the client library writes this variable, and a read of a folder writes the other.
  const names = ["NoDefaultCurrentDirectoryInExePath", "CLAUDE_CONFIG_DIR"] as const;
  let kept: Record<string, string | undefined> = {};
  beforeEach(() => {
    kept = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** The folder's version as the client library's own settings reader sees its plugins. */
  async function versionOf(policy?: (id: string) => Record<string, unknown>) {
    const home = scratchDir("infinitary-sources-plugin-home-");
    const folder = join(home, ".claude-work");
    put(join(folder, "CLAUDE.md"), "Ops rules.");
    const plugin = installClaudePlugin(home, { name: "ops-plugin", folder });
    put(join(folder, "settings.json"), JSON.stringify({ enabledPlugins: { [plugin.id]: true } }));
    if (policy) put(join(folder, "remote-settings.json"), JSON.stringify(policy(plugin.id)));
    const sources = new HomePersonalSources({
      enabled: () => true,
      saved: { get: () => undefined, set: () => {} },
      now: () => 1,
      home,
    });
    return {
      files: (await sources.of(folder).read()).files.map((file) => file.path),
    };
  }

  it("carries the plugin, and not when the folder's policy turns it off", async () => {
    const on = await versionOf();
    expect(on.files.some((path) => path.includes("ops-plugin"))).toBe(true);
    const off = await versionOf((id: string) => ({ enabledPlugins: { [id]: false } }));
    expect(off.files.some((path) => path.includes("ops-plugin"))).toBe(false);
  });
});
