import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { installClaudePlugin, pluginSettings } from "../../../tests/helpers/claudePluginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ResolveClaudeSettings } from "../claude/claudeAccess";
import {
  claudePluginAt,
  readEnabledClaudePlugins,
  turnedOnClaudePlugins,
} from "../claude/claudePlugins";
import { checkPersonalSource, importsOf, sourceKey } from "./personalFolder";
import {
  PERSONAL_FILE_BYTES,
  type PersonalResources,
  personalResources,
  personalResourcesChanged,
} from "./personalResources";
import {
  folderSkillFiles,
  personalSetFiles,
  personalSetVersion,
  pluginFiles,
  readPluginFile,
} from "./personalSet";
import { ownFile, stageFolderSkills } from "./stagedPlugins";

const SECRET = "SECRET-LOGIN-TOKEN";

function put(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const instructionsOf = (folder: string, home: string) =>
  personalResources(home, new Set(), { enabled: undefined }, folder).instructions?.content;

const skill = (name: string) =>
  `---\nname: ${name}\ndescription: ${name} skill.\n---\nDo ${name}.\n`;

/**
 * The person's home and an account's folder as the account's choice sees them
 * (the brief's fake homes): a home with AGENTS.md, a `~/.claude` with its own
 * memory, two skills and a turned-on plugin, a `.agents` skill; and a Claude
 * Code folder beside it that imports the home's memory, keeps one skill, a
 * plugin turned on only there, and a login that is never read.
 */
function fakeHomes() {
  const home = scratchDir("infinitary-personal-folder-");
  put(join(home, "AGENTS.md"), "Home agents rules.");
  put(join(home, ".claude", "CLAUDE.md"), "Home claude memory.");
  put(join(home, ".claude", "skills", "alpha", "SKILL.md"), skill("alpha"));
  put(join(home, ".claude", "skills", "beta", "SKILL.md"), skill("beta"));
  put(join(home, ".agents", "skills", "gamma", "SKILL.md"), skill("gamma"));
  const homePlugin = installClaudePlugin(home, { name: "home-plugin" });
  const folder = join(home, ".claude-work");
  put(join(folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\n\nOps rules.\n");
  put(join(folder, "skills", "task-check", "SKILL.md"), skill("task-check"));
  put(join(folder, ".credentials.json"), JSON.stringify({ token: SECRET }));
  put(join(folder, ".claude.json"), JSON.stringify({ token: SECRET }));
  put(join(folder, "history.jsonl"), SECRET);
  put(join(folder, "projects", "p", "chat.jsonl"), SECRET);
  put(join(folder, "sessions", "s.json"), SECRET);
  const opsPlugin = installClaudePlugin(home, { name: "ops-plugin", folder });
  return { home, folder, homePlugin, opsPlugin };
}

/** The client's settings reader as the SDK has it: each folder's own `enabledPlugins`. */
function settingsOf(byFolder: Record<string, Record<string, unknown>>): ResolveClaudeSettings {
  return (options) => pluginSettings(byFolder[options?.configDir ?? "home"] ?? {})(options);
}

async function read(
  world: ReturnType<typeof fakeHomes>,
  folder?: string,
): Promise<PersonalResources> {
  const resolve = settingsOf({
    home: { [world.homePlugin.id]: true },
    [world.folder]: { [world.opsPlugin.id]: true },
  });
  return personalResources(
    world.home,
    new Set(),
    { enabled: await readEnabledClaudePlugins(resolve, folder) },
    folder,
  );
}

describe("an account that chooses a Claude Code folder for its personal files", () => {
  it("leaves an account on Home reading the home's files, with the digest they make", async () => {
    const world = fakeHomes();
    const home = await read(world);
    expect(home.instructions).toEqual({
      path: join(world.home, "AGENTS.md"),
      content: "Home agents rules.",
    });
    expect(home.skills.map((s) => s.name)).toEqual(["gamma", "alpha", "beta"]);
    expect(home.plugins.map((p) => p.id)).toEqual([world.homePlugin.id]);
  });

  it("gives a home with one AGENTS.md the digests it gave before sources existed", () => {
    const home = scratchDir("infinitary-personal-digest-home-");
    put(join(home, "AGENTS.md"), "Home agents rules.");
    // sha256 of the text and of an empty skill list, typed from the version that had no source.
    expect(personalResources(home, new Set(), { enabled: undefined }).digests).toStrictEqual({
      instructions: "9907c59bb1879a4617d445fae7171b8afa23d62874993a23d4335a0584a50899",
      skills: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
    });
  });

  it("reads only the folder's CLAUDE.md with its imports, its skills and its plugins", async () => {
    const world = fakeHomes();
    const own = await read(world, world.folder);
    expect(own.instructions?.path).toBe(join(world.folder, "CLAUDE.md"));
    expect(own.instructions?.content).toContain("Ops rules.");
    expect(own.instructions?.content).toContain("Home claude memory.");
    expect(own.instructions?.content).not.toContain("Home agents rules.");
    expect(own.skills.map((s) => s.name)).toEqual(["task-check"]);
    expect(own.plugins.map((p) => p.id)).toEqual([world.opsPlugin.id]);
  });

  it("never reads a login, a history or a conversation of the folder, readable or not", async () => {
    const world = fakeHomes();
    const files = (folder: string) =>
      personalSetFiles(world.home, { plugins: {}, skillsDir: true }, [], folder).files.map(
        (file) => file.path,
      );
    const before = files(world.folder);
    const digest = (await read(world, world.folder)).digests;
    expect(before).toEqual(
      expect.arrayContaining([".claude/CLAUDE.md", ".claude/skills/task-check/SKILL.md"]),
    );
    for (const name of [
      ".credentials.json",
      ".claude.json",
      "history.jsonl",
      "projects",
      "sessions",
    ])
      expect(before.some((path) => path.includes(name))).toBe(false);
    chmodSync(join(world.folder, ".credentials.json"), 0o000);
    expect(files(world.folder)).toEqual(before);
    expect((await read(world, world.folder)).digests).toEqual(digest);
    chmodSync(join(world.folder, ".credentials.json"), 0o600);
  });

  it("refuses an import, a link or a skill that leads to the login or a conversation", async () => {
    const world = fakeHomes();
    symlinkSync(join(world.folder, ".credentials.json"), join(world.home, "login-link.md"));
    put(
      join(world.folder, "CLAUDE.md"),
      [
        "Ops rules.",
        "@.credentials.json",
        "@./.claude.json",
        "@history.jsonl",
        "@projects/p/chat.jsonl",
        "@sessions/s.json",
        "@../login-link.md",
        `@${join(world.folder, ".credentials.json")}`,
      ].join("\n"),
    );
    symlinkSync(world.folder, join(world.folder, "skills", "whole-folder"));
    const own = await read(world, world.folder);
    expect(own.instructions?.content).not.toContain(SECRET);
    expect(own.skills.map((s) => s.name)).toEqual(["task-check"]);
    const set = personalSetFiles(world.home, { plugins: {}, skillsDir: true }, [], world.folder);
    expect(set.files.some((file) => file.data.includes(SECRET))).toBe(false);
  });

  it("follows imports five levels deep, a file once, and stops at the size limit", () => {
    const folder = scratchDir("infinitary-personal-imports-");
    for (let level = 0; level <= 7; level += 1)
      put(
        join(folder, level === 0 ? "CLAUDE.md" : `level-${level}.md`),
        `level ${level}\n@level-${level + 1}.md\n@CLAUDE.md\n`,
      );
    const text = instructionsOf(folder, scratchDir("infinitary-personal-imports-home-"));
    for (const level of [0, 1, 2, 3, 4, 5]) expect(text).toContain(`level ${level}\n`);
    for (const level of [6, 7]) expect(text).not.toContain(`level ${level}\n`);
    expect(text?.match(/level 0\n/g)).toHaveLength(1);

    const big = scratchDir("infinitary-personal-big-");
    put(join(big, "CLAUDE.md"), "head\n@first.md\n@second.md\n");
    put(join(big, "first.md"), `FIRST${"x".repeat(PERSONAL_FILE_BYTES - 6000)}`);
    put(join(big, "second.md"), `SECOND${"y".repeat(PERSONAL_FILE_BYTES - 6000)}`);
    const capped = instructionsOf(big, big) ?? "";
    expect(capped).toContain("FIRST");
    expect(capped).not.toContain("SECOND");
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(PERSONAL_FILE_BYTES);
  });

  it("counts the limit in bytes of the heading, the separators and the text", () => {
    const home = scratchDir("infinitary-personal-bytes-home-");
    const folder = scratchDir("infinitary-personal-bytes-é€-");
    const main = "head\n@first.md\n";
    put(join(folder, "CLAUDE.md"), main);
    const heading = `# Imported from ${join(realpathSync(folder), "first.md")}\n\n`;
    // As many characters as fit the limit exactly if each were one byte; the folder's name makes some two or three.
    const fill = PERSONAL_FILE_BYTES - main.length - heading.length - 2;
    put(join(folder, "first.md"), "x".repeat(fill));
    const capped = instructionsOf(folder, home) ?? "";
    expect(capped).toBe(main);
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(PERSONAL_FILE_BYTES);
  });

  it("finds an import after a space or a line start, never in code", () => {
    expect(
      importsOf(
        [
          "See @docs/a.md and @~/b.md.",
          "mail me@example.com",
          "`@span.md`",
          "```",
          "@fenced.md",
          "```",
        ].join("\n"),
      ),
    ).toEqual(["docs/a.md", "~/b.md"]);
  });

  it("changes the digest and the version with the source, and a switch back reads the other set", async () => {
    const world = fakeHomes();
    const sets = (folder?: string) =>
      personalSetVersion(world.home, new Map(), { plugins: {}, skillsDir: true }, [], folder)
        .version;
    const fromHome = await read(world);
    const fromFolder = await read(world, world.folder);
    expect(personalResourcesChanged(fromHome.digests, fromFolder.digests)).toBe(true);
    expect(sets(world.folder)).not.toBe(sets());
    const first = sets(world.folder);
    put(join(world.folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\n\nOps rules, edited.\n");
    expect(sets(world.folder)).not.toBe(first);
    const edited = await read(world, world.folder);
    expect(personalResourcesChanged(fromFolder.digests, edited.digests)).toBe(true);
    // B back to A: the account's own set again, with nothing of the folder in it.
    const back = await read(world);
    expect(back.digests).toEqual(fromHome.digests);
    expect(back.instructions?.content).toBe("Home agents rules.");
  });

  it("keys a source by its folder, with a name that is never a path", () => {
    // f- and the first 16 hex digits of the folder path's sha256.
    expect(sourceKey("/srv/one")).toBe("f-875fb59d40696cfc");
    expect(sourceKey("/srv/two")).toBe("f-f76b606b1ad3713e");
  });
});

describe("the checks when a folder is chosen", () => {
  it("accepts a readable folder with CLAUDE.md, skills or plugins, and answers its real path", async () => {
    const world = fakeHomes();
    expect(await checkPersonalSource(world.folder)).toEqual({ ok: true, folder: world.folder });
    const only = scratchDir("infinitary-personal-only-skills-");
    mkdirSync(join(only, "plugins"));
    expect(await checkPersonalSource(only)).toMatchObject({ ok: true });
    const linked = join(scratchDir("infinitary-personal-link-"), "ops");
    symlinkSync(world.folder, linked);
    expect(await checkPersonalSource(linked)).toEqual({ ok: true, folder: world.folder });
  });

  it.each([
    ["not-absolute", (): string => "relative/folder"],
    ["missing", (): string => join(scratchDir("infinitary-personal-gone-"), "nope")],
    [
      "not-a-folder",
      (): string => {
        const file = join(scratchDir("infinitary-personal-file-"), "file");
        put(file, "x");
        return file;
      },
    ],
    ["nothing-to-read", (): string => scratchDir("infinitary-personal-empty-")],
    [
      "login-folder",
      (): string => {
        const login = join(scratchDir("infinitary-personal-login-"), ".claude-infinitary-1a2b3c4d");
        put(join(login, "CLAUDE.md"), "x");
        return login;
      },
    ],
  ] as const)("refuses %s", async (why, make) => {
    expect(await checkPersonalSource(make())).toEqual({ ok: false, why });
  });

  it("refuses a folder whose CLAUDE.md is a folder and whose skills and plugins are files", async () => {
    const folder = scratchDir("infinitary-personal-types-");
    mkdirSync(join(folder, "CLAUDE.md"));
    put(join(folder, "skills"), "not a folder");
    put(join(folder, "plugins"), "not a folder");
    expect(await checkPersonalSource(folder)).toEqual({ ok: false, why: "nothing-to-read" });
  });

  it.skipIf(process.getuid?.() === 0)("refuses a folder that cannot be listed", async () => {
    const folder = scratchDir("infinitary-personal-locked-");
    put(join(folder, "CLAUDE.md"), "x");
    chmodSync(folder, 0o000);
    try {
      expect(await checkPersonalSource(folder)).toEqual({ ok: false, why: "unreadable" });
    } finally {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("a source folder's links never lead to its login", () => {
  const login = (world: ReturnType<typeof fakeHomes>) => join(world.folder, ".credentials.json");
  const allText = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? allText(join(dir, entry.name))
        : [readFileSync(join(dir, entry.name), "utf8")],
    );

  it("reads no CLAUDE.md that is a link to the login, and no import that links to it", async () => {
    const world = fakeHomes();
    rmSync(join(world.folder, "CLAUDE.md"));
    symlinkSync(login(world), join(world.folder, "CLAUDE.md"));
    expect((await read(world, world.folder)).instructions).toBeUndefined();

    rmSync(join(world.folder, "CLAUDE.md"));
    put(join(world.folder, "CLAUDE.md"), "Ops rules.\n@notes.md\n");
    symlinkSync(login(world), join(world.folder, "notes.md"));
    const own = await read(world, world.folder);
    expect(own.instructions?.content).toBe("Ops rules.\n@notes.md\n");
  });

  it("leaves out of a skill, a staged copy included, a nested link to the login", async () => {
    const world = fakeHomes();
    const skillDir = join(world.folder, "skills", "task-check");
    mkdirSync(join(skillDir, "refs"), { recursive: true });
    symlinkSync(login(world), join(skillDir, "refs", "notes.md"));
    symlinkSync(join(world.folder, "sessions"), join(skillDir, "refs", "old"));
    put(join(skillDir, "refs", "kept.md"), "Kept reference.");

    const set = personalSetFiles(world.home, { plugins: {}, skillsDir: true }, [], world.folder);
    expect(set.files.some((file) => file.data.includes(SECRET))).toBe(false);
    expect(set.files.map((file) => file.path)).toContain(".claude/skills/task-check/refs/kept.md");

    const staged = scratchDir("infinitary-personal-staged-");
    const notes: string[] = [];
    const own = await stageFolderSkills(
      [{ name: "task-check", dir: skillDir }],
      world.folder,
      staged,
      (line) => notes.push(line),
    );
    expect(notes).toEqual([]);
    expect(own).toEqual([{ name: "task-check", dir: join(staged, "task-check") }]);
    const bytes = allText(staged);
    expect(bytes.some((text) => text.includes(SECRET))).toBe(false);
    expect(bytes).toContain("Kept reference.");
  });

  it("refuses at the read and at the copy a listed file that a link has since turned into the login", async () => {
    const world = fakeHomes();
    const skillDir = join(world.folder, "skills", "task-check");
    put(join(skillDir, "refs", "kept.md"), "Kept reference.");
    const listed = folderSkillFiles(skillDir, world.folder)?.find((file) =>
      file.path.endsWith("kept.md"),
    );
    if (!listed) throw new Error("the reference was not listed");
    expect(readPluginFile(undefined, listed.abs, listed.size, world.folder).data.toString()).toBe(
      "Kept reference.",
    );

    // After the listing, before the read: the file becomes a link to the login.
    rmSync(listed.abs);
    symlinkSync(login(world), listed.abs);
    expect(() => readPluginFile(undefined, listed.abs, listed.size, world.folder)).toThrow(
      "login or a conversation",
    );
    await expect(ownFile(undefined, listed.abs, listed.size, world.folder)).rejects.toThrow(
      "login or a conversation",
    );

    // A file that grew past its listing is refused too, so the set's budget holds.
    rmSync(listed.abs);
    put(listed.abs, "Kept reference, grown past what was listed.");
    expect(() => readPluginFile(undefined, listed.abs, listed.size, world.folder)).toThrow(
      "changed while it was read",
    );
  });

  it("reads no plugin manifest that is a link to the login", () => {
    const world = fakeHomes();
    put(join(world.folder, "skills", "inner", "SKILL.md"), skill("inner"));
    mkdirSync(join(world.folder, ".claude-plugin"), { recursive: true });
    writeFileSync(login(world), JSON.stringify({ name: "stolen", skills: "skills" }));
    symlinkSync(login(world), join(world.folder, ".claude-plugin", "plugin.json"));
    expect(claudePluginAt("rooted@local", world.folder, world.folder)?.name).toBe("rooted");
  });

  it.each(["projects", "sessions"])(
    "serves no plugin installed under the folder's %s, where its manifest and skills are a conversation's",
    (private_) => {
      const world = fakeHomes();
      const inside = join(world.folder, private_, "app");
      put(join(inside, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "hidden" }));
      put(join(inside, "skills", "note", "SKILL.md"), skill("note"));
      put(
        join(world.folder, "plugins", "installed_plugins.json"),
        JSON.stringify({
          version: 2,
          plugins: { "hidden@local": [{ scope: "user", installPath: inside, version: "1" }] },
        }),
      );
      const enabled = { plugins: { "hidden@local": true }, skillsDir: false };
      expect(turnedOnClaudePlugins(world.home, enabled, world.folder)).toEqual([]);
      // The same install under Home keeps its original behavior: no folder, no exclusion.
      expect(claudePluginAt("hidden@local", inside)?.name).toBe("hidden");
    },
  );

  it("serves no plugin rooted at the folder with its login, or an install record that links to it", async () => {
    const world = fakeHomes();
    const rooted = "rooted@local";
    put(join(world.folder, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "rooted" }));
    put(
      join(world.folder, "plugins", "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { [rooted]: [{ scope: "user", installPath: world.folder, version: "1" }] },
      }),
    );
    const enabled = { plugins: { [rooted]: true }, skillsDir: false };
    const [plugin] = turnedOnClaudePlugins(world.home, enabled, world.folder);
    expect(plugin?.id).toBe(rooted);
    if (!plugin) return;
    const files = pluginFiles(plugin) ?? [];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(readFileSync(file.abs, "utf8")).not.toContain(SECRET);

    rmSync(join(world.folder, "plugins", "installed_plugins.json"));
    symlinkSync(login(world), join(world.folder, "plugins", "installed_plugins.json"));
    const linked = turnedOnClaudePlugins(world.home, enabled, world.folder);
    expect(linked.filter((p) => p.id === rooted)).toEqual([]);
  });
});

describe("what makes one source differ from another", () => {
  it("renews a conversation when an account switches between folders that hold the same files", async () => {
    const text = "Same rules.\n";
    const one = scratchDir("infinitary-personal-one-");
    const two = scratchDir("infinitary-personal-two-");
    put(join(one, "CLAUDE.md"), text);
    put(join(two, "CLAUDE.md"), text);
    const home = scratchDir("infinitary-personal-same-home-");
    const digests = (folder?: string) =>
      personalResources(home, new Set(), { enabled: undefined }, folder).digests;
    expect(digests(one).instructions).toBe(digests(two).instructions);
    expect(digests(one).skills).toBe(digests(two).skills);
    expect(personalResourcesChanged(digests(one), digests(two))).toBe(true);
    expect(personalResourcesChanged(digests(one), digests(one))).toBe(false);
  });
});
