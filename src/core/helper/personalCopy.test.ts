import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { personalSkillKey } from "@shared/personalSkills";
import { describe, expect, it } from "vitest";
import {
  installClaudePlugin,
  linkOutsidePlugin,
  OUTSIDE_THE_PLUGIN,
  pluginSettings,
} from "../../../tests/helpers/claudePluginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readEnabledClaudePlugins } from "../claude/claudePlugins";
import { createManagedPolicy } from "../policy/managedPolicy";
import { personalResources } from "../session/personalResources";
import {
  type PersonalFile,
  personalFingerprint,
  personalFingerprintOf,
  personalSetFiles,
  pluginFiles,
} from "../session/personalSet";
import { followPersonalPolicy, keepOrdered, PersonalCopy, type PersonalKeep } from "./personalCopy";

/**
 * The home's set as a computer that runs work keeps it
 * (docs/personal-resources.md, "One set, kept on each computer"): what it
 * keeps matches the fingerprint the home named, stays inside the reader's
 * folders, and replaces the version before it whole.
 */

function set(files: PersonalFile[], since = 1): PersonalKeep {
  return {
    version: personalFingerprint(files),
    since,
    files: files.map((file) => ({
      path: file.path,
      data: file.data.toString("base64"),
      ...(file.exec ? { exec: true } : {}),
    })),
  };
}

const skill = (text: string): PersonalFile[] => [
  { path: "AGENTS.md", data: Buffer.from(text), exec: false },
  {
    path: ".claude/skills/rivets/SKILL.md",
    data: Buffer.from("---\nname: rivets\ndescription: Rivets.\n---\n"),
    exec: false,
  },
  { path: ".claude/skills/rivets/count.sh", data: Buffer.from("echo 2\n"), exec: true },
];

describe("the personal set a computer keeps", () => {
  it("keeps the home's files under its current folder, executable where the home's were", () => {
    const dir = scratchDir("infinitary-personal-copy-");
    const copy = new PersonalCopy(dir);
    expect(copy.held()).toBeUndefined();
    const sent = set(skill("Rule one.\n"), 42);
    expect(copy.keep(sent)).toEqual({ version: sent.version, since: 42, files: 3 });
    expect(copy.held()).toEqual({ version: sent.version, since: 42, files: 3 });
    expect(readFileSync(join(copy.root(), "AGENTS.md"), "utf8")).toBe("Rule one.\n");
    expect(statSync(join(copy.root(), ".claude/skills/rivets/count.sh")).mode & 0o111).not.toBe(0);
    expect(statSync(join(copy.root(), ".claude/skills/rivets/SKILL.md")).mode & 0o111).toBe(0);
  });

  it("replaces the version before it whole and keeps nothing else", () => {
    const dir = scratchDir("infinitary-personal-copy-");
    const copy = new PersonalCopy(dir);
    const first = set(skill("Rule one.\n"));
    copy.keep(first);
    const second = set([{ path: "AGENTS.md", data: Buffer.from("Rule two.\n"), exec: false }], 2);
    copy.keep(second);
    expect(copy.held()?.version).toBe(second.version);
    expect(readFileSync(join(copy.root(), "AGENTS.md"), "utf8")).toBe("Rule two.\n");
    expect(existsSync(join(copy.root(), ".claude"))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(
      ["current", `v-${second.version}`, `v-${second.version}.json`].sort(),
    );
  });

  it("refuses a set whose files do not have the fingerprint the home named, and keeps the one before", () => {
    const dir = scratchDir("infinitary-personal-copy-");
    const copy = new PersonalCopy(dir);
    const first = set(skill("Rule one.\n"));
    copy.keep(first);
    const torn = {
      ...set(skill("Rule two.\n")),
      version: personalFingerprint(skill("Rule three.\n")),
    };
    expect(() => copy.keep(torn)).toThrow(/another fingerprint/);
    expect(copy.held()?.version).toBe(first.version);
    expect(readFileSync(join(copy.root(), "AGENTS.md"), "utf8")).toBe("Rule one.\n");
    expect(readdirSync(dir).filter((name) => name.startsWith(".incoming-"))).toEqual([]);
  });

  it("refuses a file outside the instruction files and the skill folders", () => {
    for (const path of [
      "../AGENTS.md",
      "/etc/AGENTS.md",
      ".ssh/config",
      ".claude/settings.json",
      ".claude/skills/README.md",
      ".claude/skills/rivets/../../settings.json",
      ".agents/skills/./rivets/SKILL.md",
      ".claude/plugins/README.md",
      ".claude/plugins/../settings.json",
      ".claude/plugins/.hidden/SKILL.md",
      ".claude/plugin/tools@market/SKILL.md",
    ]) {
      const dir = scratchDir("infinitary-personal-copy-");
      const files = [{ path, data: Buffer.from("x"), exec: false }];
      expect(() => new PersonalCopy(dir).keep(set(files)), path).toThrow(/outside its folders/);
      expect(new PersonalCopy(dir).held(), path).toBeUndefined();
    }
  });

  // Issue #2693: a computer whose kept folder was emptied said it kept the
  // set, so nothing ever filled it again and calls under its hooks stopped.
  it("asks for a set whose kept folder is empty again, and fills it when it is sent", () => {
    const copy = new PersonalCopy(scratchDir("infinitary-personal-copy-"));
    const sent = set(skill("Rule one.\n"), 42);
    copy.keep(sent);
    for (const name of readdirSync(copy.root()))
      rmSync(join(copy.root(), name), { recursive: true });
    expect(copy.held()).toBeUndefined();
    expect(copy.keep(sent)).toEqual({ version: sent.version, since: 42, files: 3 });
    expect(copy.held()?.version).toBe(sent.version);
    expect(readFileSync(join(copy.root(), "AGENTS.md"), "utf8")).toBe("Rule one.\n");
  });

  it("fills a kept set that lost one of its files when it is sent", () => {
    const copy = new PersonalCopy(scratchDir("infinitary-personal-copy-"));
    const sent = set(skill("Rule one.\n"));
    copy.keep(sent);
    rmSync(join(copy.root(), "AGENTS.md"));
    copy.keep(sent);
    expect(readFileSync(join(copy.root(), "AGENTS.md"), "utf8")).toBe("Rule one.\n");
  });

  // INF-11292's plan, part personal-hooks: the approved copies of a hook's
  // files travel in the personal set and run there.
  it("keeps a hook's approved copy under its fingerprint, executable, and refuses any other hook path", () => {
    const data = Buffer.from("#!/bin/sh\nexit 0\n");
    const sha = "a".repeat(64);
    const dir = scratchDir("infinitary-personal-copy-");
    const copy = new PersonalCopy(dir);
    copy.keep(set([{ path: `.infinitary-hooks/${sha}/guard.sh`, data, exec: true }]));
    const kept = join(copy.root(), ".infinitary-hooks", sha, "guard.sh");
    expect(readFileSync(kept)).toEqual(data);
    expect(statSync(kept).mode & 0o100).toBe(0o100);
    for (const path of [
      ".infinitary-hooks/guard.sh",
      `.infinitary-hooks/${sha.slice(1)}/guard.sh`,
      `.infinitary-hooks/${sha}/nested/guard.sh`,
      `.infinitary-hooks/${sha}/..`,
    ]) {
      const refused = scratchDir("infinitary-personal-copy-");
      const files = [{ path, data, exec: false }];
      expect(() => new PersonalCopy(refused).keep(set(files)), path).toThrow(/outside its folders/);
    }
  });

  // The captain's feature request: plugin skills reach every computer without
  // manual links, and follow plugin updates.
  it("keeps a turned-on plugin's skills and own files under its id, never its other parts", async () => {
    const home = scratchDir("infinitary-personal-plugin-home-");
    const plugin = installClaudePlugin(home, { name: "claude-security", version: "0.12.0" });
    const setting = await readEnabledClaudePlugins(pluginSettings({ [plugin.id]: true }));
    const sent = personalSetFiles(home, setting);
    const inside = `.claude/plugins/${plugin.id}`;
    expect(sent.files.map((file) => file.path).sort()).toEqual(
      [
        `${inside}/.claude-plugin/plugin.json`,
        `${inside}/README.md`,
        `${inside}/scripts/lib/finding.py`,
        `${inside}/scripts/render_report.py`,
        `${inside}/skills/claude-security/SKILL.md`,
      ].sort(),
    );
    // A computer without the plugins change is sent the set without them.
    expect(personalSetFiles(home, undefined).files).toEqual([]);
    const copy = new PersonalCopy(scratchDir("infinitary-personal-copy-"));
    copy.keep(set(sent.files));
    expect(personalFingerprintOf(copy.root())).toBe(personalFingerprint(sent.files));
    expect(statSync(join(copy.root(), inside, "scripts/render_report.py")).mode & 0o111).not.toBe(
      0,
    );
    const kept = personalResources(copy.root(), new Set(), { kept: true });
    expect(kept.plugins).toEqual([
      {
        id: plugin.id,
        name: "claude-security",
        root: join(copy.root(), inside),
        skills: [
          { name: "claude-security", dir: join(copy.root(), inside, "skills/claude-security") },
        ],
      },
    ]);
    const home2 = personalResources(home, new Set(), { enabled: setting });
    expect(kept.digests).toEqual(home2.digests);
    // An update is a new version of the set, under the same paths: one send, nothing to relink.
    installClaudePlugin(home, { name: "claude-security", version: "0.13.0" });
    const updated = personalSetFiles(home, setting).files;
    expect(updated.map((file) => file.path)).toEqual(sent.files.map((file) => file.path));
    expect(personalFingerprint(updated)).not.toBe(personalFingerprint(sent.files));
  });

  // A plugin's links reach only its own files: nothing outside it reaches another computer.
  it("leaves out a plugin's links that lead outside it, and keeps both paths to its own folder", async () => {
    const home = scratchDir("infinitary-personal-plugin-links-");
    const plugin = installClaudePlugin(home, { name: "claude-security" });
    linkOutsidePlugin(home, plugin.root);
    const setting = await readEnabledClaudePlugins(pluginSettings({ [plugin.id]: true }));
    const inside = `.claude/plugins/${plugin.id}`;
    const sent = personalSetFiles(home, setting).files;
    const paths = sent.map((file) => file.path);
    expect(paths).toContain(`${inside}/scripts/render_report.py`);
    expect(paths).toContain(`${inside}/tools/render_report.py`);
    for (const path of paths) expect(path).not.toMatch(/keys\.txt|references|leaked|linked-file/);
    expect(sent.filter((file) => file.data.includes(OUTSIDE_THE_PLUGIN))).toEqual([]);
    const listed = personalResources(home, new Set(), { enabled: setting }).plugins;
    expect(listed.flatMap((each) => each.skills.map((skill) => skill.name))).toEqual([
      "claude-security",
    ]);
  });

  // A turned-off skill is never staged or sent, and the set's version moves so
  // each computer is sent it once.
  it("leaves a turned-off skill's files out of the set and moves its version", async () => {
    const home = scratchDir("infinitary-personal-hidden-set-");
    for (const name of ["lavish", "vision"]) {
      mkdirSync(join(home, ".claude", "skills", name), { recursive: true });
      writeFileSync(join(home, ".claude", "skills", name, "SKILL.md"), `${name} body`);
      writeFileSync(join(home, ".claude", "skills", name, "notes.md"), `${name} notes`);
    }
    const plugin = installClaudePlugin(home, { name: "claude-security" });
    const setting = await readEnabledClaudePlugins(pluginSettings({ [plugin.id]: true }));
    const everything = personalSetFiles(home, setting);
    const hidden = new Set(["vision", `${plugin.id}/claude-security`]);
    const sent = personalSetFiles(home, setting, [], hidden);
    expect(everything.files.map((file) => file.path)).toContain(".claude/skills/vision/notes.md");
    expect(sent.files.map((file) => file.path).sort()).toEqual([
      ".claude/skills/lavish/SKILL.md",
      ".claude/skills/lavish/notes.md",
    ]);
    expect(personalFingerprint(sent.files)).not.toBe(personalFingerprint(everything.files));
    const copy = new PersonalCopy(scratchDir("infinitary-personal-copy-"));
    copy.keep(set(sent.files));
    expect(
      personalResources(copy.root(), new Set(), { kept: true }).skills.map((s) => s.name),
    ).toEqual(["lavish"]);
  });

  // The maintainers' review: a computer that runs work leaves a plugin's
  // turned-off skill out while that plugin keeps another skill on.
  it("leaves a plugin's turned-off skill out of the kept copy while its other skill stays on", async () => {
    const home = scratchDir("infinitary-personal-hidden-plugin-skill-");
    const plugin = installClaudePlugin(home, { name: "release-tools" });
    putSkill(plugin.root, "skills/changelog", "Write the changelog.");
    const setting = await readEnabledClaudePlugins(pluginSettings({ [plugin.id]: true }));
    const turnedOff = new Set([personalSkillKey("changelog", plugin.id)]);
    const everything = keptFrom(personalSetFiles(home, setting).files);
    expect(everything.plugins).toEqual([`${plugin.id}/changelog`, `${plugin.id}/release-tools`]);
    const sent = personalSetFiles(home, setting, [], turnedOff).files;
    const kept = keptFrom(sent);
    expect(kept.plugins).toEqual([`${plugin.id}/release-tools`]);
    expect(sent.map((file) => file.path)).toContain(
      `.claude/plugins/${plugin.id}/scripts/render_report.py`,
    );
    expect(sent.filter((file) => file.path.includes("/skills/changelog/"))).toEqual([]);
    // The copy a crewmate here reads holds none of its files either (`stagePluginTrees`).
    const [offered] = personalResources(home, new Set(), { enabled: setting }, turnedOff).plugins;
    expect(
      offered &&
        pluginFiles(offered)
          ?.map((file) => file.path)
          .sort(),
    ).toEqual([
      ".claude-plugin/plugin.json",
      "README.md",
      "scripts/lib/finding.py",
      "scripts/render_report.py",
      "skills/release-tools/SKILL.md",
    ]);
  });

  // The maintainers' review: a plugin's skill that a turned-off folder skill
  // of its name keeps out at home stays out on a computer that runs work.
  it("keeps a plugin's skill shadowed by a turned-off folder skill out of the kept copy", async () => {
    const home = scratchDir("infinitary-personal-hidden-shadowed-");
    const plugin = installClaudePlugin(home, { name: "release-tools" });
    putSkill(plugin.root, "skills/changelog", "Write the changelog.");
    putSkill(home, ".claude/skills/changelog", "The person's own changelog.");
    const setting = await readEnabledClaudePlugins(pluginSettings({ [plugin.id]: true }));
    const turnedOff = new Set(["changelog"]);
    const atHome = personalResources(home, new Set(), { enabled: setting }, turnedOff);
    expect(offeredNames(atHome)).toEqual({ folders: [], plugins: [`${plugin.id}/release-tools`] });
    expect(keptFrom(personalSetFiles(home, setting, [], turnedOff).files)).toEqual(
      offeredNames(atHome),
    );
  });

  // The maintainers' review, for a skill a plugin's manifest names by its own
  // path written with a trailing slash, as a plugin author may write it.
  it("leaves out a turned-off skill its plugin's manifest names with a trailing slash", async () => {
    const home = scratchDir("infinitary-personal-hidden-declared-");
    const plugin = installClaudePlugin(home, { name: "release-tools" });
    writeFileSync(
      join(plugin.root, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "release-tools", version: "1.0.0", skills: ["./changelog/"] }),
    );
    putSkill(plugin.root, "changelog", "Write the changelog.");
    const setting = await readEnabledClaudePlugins(pluginSettings({ [plugin.id]: true }));
    const turnedOff = new Set([personalSkillKey("changelog", plugin.id)]);
    expect(keptFrom(personalSetFiles(home, setting).files).plugins).toEqual([
      `${plugin.id}/release-tools`,
      `${plugin.id}/changelog`,
    ]);
    const sent = personalSetFiles(home, setting, [], turnedOff).files;
    expect(keptFrom(sent).plugins).toEqual([`${plugin.id}/release-tools`]);
    expect(sent.filter((file) => file.path.includes("/changelog/"))).toEqual([]);
  });
});

function putSkill(root: string, folder: string, description: string): void {
  const dir = join(root, ...folder.split("/"));
  mkdirSync(dir, { recursive: true });
  const name = folder.split("/").at(-1);
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n`);
}

function offeredNames(read: ReturnType<typeof personalResources>): {
  folders: string[];
  plugins: string[];
} {
  return {
    folders: read.skills.map((skill) => skill.name),
    plugins: read.plugins.flatMap((plugin) =>
      plugin.skills.map((skill) => personalSkillKey(skill.name, plugin.id)),
    ),
  };
}

/** What a computer that runs work offers from the set it was sent. */
function keptFrom(files: PersonalFile[]): { folders: string[]; plugins: string[] } {
  const copy = new PersonalCopy(scratchDir("infinitary-personal-copy-"));
  copy.keep(set(files));
  return offeredNames(personalResources(copy.root(), new Set(), { kept: true }));
}

// A work computer's own disablePersonalResources keeps none of the home's
// set on its disk, whatever the home sends (docs/managed-policy.md, "The
// skill and personal-resource keys").
describe("the personal set under the computer's own disablePersonalResources", () => {
  it("removes the set kept before the key turned on, and refuses the next one", async () => {
    const policyDir = scratchDir("infinitary-personal-policy-");
    const policy = await createManagedPolicy({ standIns: { policyDir } });
    const dir = scratchDir("infinitary-personal-copy-");
    const copy = new PersonalCopy(dir);
    const following = followPersonalPolicy(copy, policy, (line) => {
      throw new Error(line);
    });
    try {
      expect((await keepOrdered(copy, [set(skill("First."))])).personal.files).toBe(3);
      expect(readFileSync(join(copy.root(), "AGENTS.md"), "utf8")).toBe("First.");

      writeFileSync(
        join(policyDir, "managed-policy.json"),
        JSON.stringify({ disablePersonalResources: true }),
      );
      await policy.refresh();
      await following.cleared();
      expect(existsSync(dir)).toBe(false);
      expect(copy.held()).toBeUndefined();

      await expect(keepOrdered(copy, [set(skill("Second."))], true)).rejects.toThrow(
        "This computer's administrator turned off personal instructions and skills.",
      );
      expect(existsSync(dir)).toBe(false);
    } finally {
      following.stop();
      policy.stop();
    }
  });

  it("removes a set already kept when it starts under the key", async () => {
    const policyDir = scratchDir("infinitary-personal-policy-");
    writeFileSync(
      join(policyDir, "managed-policy.json"),
      JSON.stringify({ disablePersonalResources: true }),
    );
    const dir = scratchDir("infinitary-personal-copy-");
    new PersonalCopy(dir).keep(set(skill("Kept before.")));
    const policy = await createManagedPolicy({ standIns: { policyDir } });
    const following = followPersonalPolicy(new PersonalCopy(dir), policy, (line) => {
      throw new Error(line);
    });
    await following.cleared();
    following.stop();
    policy.stop();
    expect(existsSync(dir)).toBe(false);
  });
});
