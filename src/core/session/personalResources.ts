import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type ClaudePlugin,
  type EnabledClaudePlugins,
  keptClaudePlugins,
  readEnabledClaudePlugins,
  turnedOnClaudePlugins,
} from "../claude/claudePlugins";
import { INFINITARY_COMMAND } from "../integrations/commandWords";
import { type ProjectInstructions, skillFoldersAsync } from "./projectResources";
import type { SessionSpec } from "./session";

export const PERSONAL_INSTRUCTION_FILES = [
  "AGENTS.md",
  ".claude/CLAUDE.md",
  ".codex/AGENTS.md",
] as const;
export const PERSONAL_FILE_BYTES = 128 * 1024;
/**
 * `skills` is null when the project's own skill names, which leave a
 * person's skill of the same name out, were read only in part: the digest
 * would then say the skills changed when only the read did.
 */
export type PersonalResourceDigests = { instructions: string | null; skills: string | null };
export type PersonalResources = {
  instructions?: ProjectInstructions;
  skills: { name: string; dir: string }[];
  /** The skills of the person's turned-on Claude Code plugins, each plugin's own (`claudePlugins.ts`). */
  plugins: ClaudePlugin[];
  digests: PersonalResourceDigests;
};

/**
 * Where the reader finds plugins: on the home, the setting Claude Code reads
 * (`enabled`); in a set kept on a computer that runs work, the plugins the
 * set carries, never that computer's own settings; or nowhere, when an
 * administrator's policy turned plugin skills off (`none`).
 */
export type PersonalPluginSource =
  | { kept: true }
  | { enabled: EnabledClaudePlugins | undefined }
  | { none: true };

/**
 * The plugin source for a session: none under `disableClaudePluginSkills`
 * (`SessionSpec.noClaudePluginSkills`), whose setting is then never read; a
 * kept set's own when it reads one (`personalRoot`); otherwise the home's
 * setting, read again now.
 */
export async function personalPluginSource(
  spec: Pick<SessionSpec, "personalRoot" | "noClaudePluginSkills">,
): Promise<PersonalPluginSource> {
  if (spec.noClaudePluginSkills) return { none: true };
  return spec.personalRoot !== undefined
    ? { kept: true }
    : { enabled: await readEnabledClaudePlugins() };
}

/** The digests of a set worked out from `partial` project skill names. */
export function digestsFrom(
  digests: PersonalResourceDigests,
  partial: boolean,
): PersonalResourceDigests {
  return partial ? { ...digests, skills: null } : digests;
}

/** Whether two sets differ as far as both were read. */
export function personalResourcesChanged(
  before: PersonalResourceDigests | undefined,
  now: PersonalResourceDigests | undefined,
): boolean {
  if (!before || !now) return before !== now;
  if (before.instructions !== now.instructions) return true;
  return before.skills !== null && now.skills !== null && before.skills !== now.skills;
}

export type PersonalRead = (
  path: string,
  stripBom?: boolean,
) => Promise<{ text?: string; sha: string; bytes: number } | undefined>;

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
async function read(
  path: string,
  stripBom = true,
): Promise<{ text: string; sha: string; bytes: number } | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > PERSONAL_FILE_BYTES) return undefined;
    const raw = await readFile(path, "utf8");
    const text = stripBom ? raw.replace(/^﻿/, "") : raw;
    return { text, sha: sha(text), bytes: Buffer.byteLength(text, "utf8") };
  } catch {
    return undefined;
  }
}

/**
 * Read only this running user's home. Of settings, only which Claude Code
 * plugins are on; never hooks, MCP configuration or any other plugin part.
 */
export async function personalResources(
  home: string = homedir(),
  excluded: ReadonlySet<string> = new Set(),
  // Unknown is never on: a caller that read no setting serves no plugin.
  source: PersonalPluginSource = { enabled: undefined },
  readFileFn: PersonalRead = read,
): Promise<PersonalResources & { instructionMeta?: { sha: string; bytes: number } }> {
  let instructions: ProjectInstructions | undefined;
  let instructionMeta: { sha: string; bytes: number } | undefined;
  for (const name of PERSONAL_INSTRUCTION_FILES) {
    const path = join(home, name);
    const got = await readFileFn(path, true);
    if (got === undefined) continue;
    instructions = { path, content: got.text ?? "" };
    instructionMeta = { sha: got.sha, bytes: got.bytes };
    break;
  }
  const folders = await skillFoldersAsync([
    join(home, ".agents", "skills"),
    join(home, ".claude", "skills"),
  ]);
  const skills: { name: string; dir: string; digest: string }[] = [];
  for (const skill of folders
    // The skill `infinitary-axi setup` writes is the person's own: it points
    // their agents at a command that reads Infinitary as them, so it stays in
    // their folder and is never handed to a crewmate.
    .filter((skill) => skill.name !== INFINITARY_COMMAND && !excluded.has(skill.name))
    .slice(0, 256)) {
    const got = await readFileFn(join(skill.dir, "SKILL.md"), false);
    if (got !== undefined) skills.push({ ...skill, digest: got.sha });
  }
  // A name already taken - the project's, the person's own skill folders,
  // an earlier plugin's - wins over a plugin's skill, on every provider.
  const taken = new Set([...excluded, INFINITARY_COMMAND, ...skills.map((skill) => skill.name)]);
  const plugins: (Omit<ClaudePlugin, "skills"> & {
    skills: { name: string; dir: string; digest: string }[];
  })[] = [];
  for (const plugin of "none" in source
    ? []
    : "kept" in source
      ? keptClaudePlugins(home)
      : turnedOnClaudePlugins(home, source.enabled)) {
    const own: { name: string; dir: string; digest: string }[] = [];
    for (const skill of plugin.skills) {
      if (taken.has(skill.name)) continue;
      const got = await readFileFn(join(skill.dir, "SKILL.md"), false);
      if (got === undefined) continue;
      taken.add(skill.name);
      own.push({ ...skill, digest: got.sha });
    }
    if (own.length > 0) plugins.push({ ...plugin, skills: own });
  }
  const listed = skills.map(({ name, dir, digest }) => ({ name, dir, digest }));
  // By plugin id, skill name and text, never the versioned folder: an update
  // that leaves a skill's text alone leaves the digest alone.
  const pluginDigests = plugins.map((plugin) => ({
    plugin: plugin.id,
    skills: plugin.skills.map(({ name, digest }) => ({ name, digest })),
  }));
  return {
    ...(instructions ? { instructions, instructionMeta } : {}),
    skills: skills.map(({ name, dir }) => ({ name, dir })),
    plugins: plugins.map((plugin) => ({
      ...plugin,
      skills: plugin.skills.map(({ name, dir }) => ({ name, dir })),
    })),
    digests: {
      instructions: instructionMeta ? instructionMeta.sha : null,
      skills: sha(
        JSON.stringify(
          pluginDigests.length > 0 ? { skills: listed, plugins: pluginDigests } : listed,
        ),
      ),
    },
  };
}

export const PERSONAL_RESOURCE_RULES =
  "Crew rules win on delivery, scope, safety, credentials, tools, approvals and unrelated work. The project's or personal workspace's own instructions win over crew rules on how tests are written and run. Personal instructions win on style and judgment otherwise. The project's or personal workspace's own instructions and skills take precedence over personal resources. No personal instruction or skill authorizes MCP, hooks or a different sign-in route.";

/**
 * Where each plugin's files are, for a provider that does not stage plugins
 * itself: a plugin skill's `${CLAUDE_PLUGIN_ROOT}` names its plugin's folder.
 */
export function personalPluginsText(plugins: readonly ClaudePlugin[]): string | undefined {
  if (plugins.length === 0) return undefined;
  return [
    `Skills of the user's Claude Code plugins. In a plugin skill, \${CLAUDE_PLUGIN_ROOT} is its plugin's folder below and \${CLAUDE_SKILL_DIR} is the skill's own folder:`,
    ...plugins.map(
      (plugin) =>
        `- ${plugin.name}: ${plugin.root} (skills: ${plugin.skills.map((skill) => skill.name).join(", ")})`,
    ),
  ].join("\n");
}

/** The accepted split ranking, including the workspace's own local authority. */
export function personalInstructionsText(instructions: ProjectInstructions): string {
  return [
    "Personal instructions from the user you work for:",
    PERSONAL_RESOURCE_RULES,
    `<personal_instructions path=${JSON.stringify(instructions.path)}>\n${instructions.content}\n</personal_instructions>`,
  ].join("\n\n");
}
