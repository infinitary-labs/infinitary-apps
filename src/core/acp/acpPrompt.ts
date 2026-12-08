import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FmUsage } from "@shared/events";
import { servedTextBlocks } from "@shared/servedFrame";
import type { ServedInstructions } from "../orchestrator/seat";
import {
  PERSONAL_RESOURCE_RULES,
  personalInstructionsText,
  personalResources,
} from "../session/personalResources";
import { projectInstructions, projectSkillFolders } from "../session/projectResources";
import type { SessionImage, SessionSpec } from "../session/session";

/**
 * What a crewmate's prompt carries to a program spoken to over the Agent
 * Client Protocol. The protocol has no field for instructions, so the app's
 * arrive as words at the head of a prompt (`crewInstructionsText`), built
 * the way Pi and Claude serve theirs.
 */

/**
 * A crewmate's instructions as the head of a prompt: the role's base, the
 * served text, the program's own notes (`notes`, in order), the working
 * copy's own instruction file, read now, the person's own instructions
 * under the personal opt-in, and the skills - the working copy's, the
 * person's under the opt-in, then the runbook skills none of them names
 * (FI3-789, as Pi and Claude serve them).
 */
export function crewInstructionsText(options: {
  spec: SessionSpec;
  served: ServedInstructions | undefined;
  notes: readonly string[];
  /** The home the person's own instructions and skills are read from, when the spec names none. */
  home: string | undefined;
  runbookSkills: readonly { name: string; dir: string }[];
}): string {
  const { spec } = options;
  const parts = [spec.instructions.base];
  if (options.served?.text) parts.push(options.served.text);
  for (const note of options.notes) if (note) parts.push(note);
  const project = projectInstructions(spec.cwd);
  if (project) {
    parts.push(
      // i18n-exempt: served to the crewmate's model, never shown
      `The working copy's own instructions, from ${project.path}:\n<project_instructions>\n${project.content}\n</project_instructions>`,
    );
  }
  const projectSkills = projectSkillFolders(spec);
  const personal = spec.personalResources
    ? personalResources(
        spec.personalRoot ?? options.home,
        new Set(projectSkills.map((skill) => skill.name)),
        // The program is given no plugin's files, so its skills stay out
        // under the policy as they always have here.
        spec.noClaudePluginSkills ? { none: true } : undefined,
      )
    : undefined;
  if (personal) {
    parts.push(
      personal.instructions
        ? personalInstructionsText(personal.instructions)
        : PERSONAL_RESOURCE_RULES,
    );
  }
  const taken = new Set<string>();
  const lines: string[] = [];
  for (const skill of [...projectSkills, ...(personal?.skills ?? []), ...options.runbookSkills]) {
    if (taken.has(skill.name)) continue;
    taken.add(skill.name);
    lines.push(skillLine(skill));
  }
  if (lines.length > 0) {
    parts.push(
      // i18n-exempt: served to the crewmate's model, never shown
      `Your skills: when your work matches a skill's description, read its SKILL.md with your file tool before you go on, and follow it.\n${lines.join("\n")}`,
    );
  }
  // i18n-exempt: served to the crewmate's model, never shown
  return `The task's instructions follow. They hold for every turn until new ones arrive.\n<instructions>\n${parts.join("\n\n")}\n</instructions>`;
}

/** A skill as its model reads it: its name, where its SKILL.md is, and its description. */
export function skillLine(skill: { name: string; dir: string }): string {
  const file = join(skill.dir, "SKILL.md");
  let head = "";
  try {
    head = readFileSync(file, "utf8");
  } catch {
    // Unreadable: listed by its name and file alone.
  }
  const description = /^description:\s*(.+)$/m.exec(head)?.[1]?.trim();
  return `- ${skill.name} (${file})${description ? `: ${description}` : ""}`;
}

/** A prompt's blocks: its words, then its images. */
export function promptBlocks(text: string, images?: SessionImage[]): Record<string, unknown>[] {
  return [
    // A person's typed words go as a text block of their own (`servedTextBlocks`).
    ...servedTextBlocks(text).map((block) => ({ type: "text", text: block })),
    ...(images ?? []).map((image) => ({
      type: "image",
      data: image.data,
      mimeType: image.mimeType,
    })),
  ];
}

/** Two answers' usage added up; a prompt cut short by a steer reports none. */
export function addedUsage(
  sum: FmUsage | undefined,
  more: FmUsage | undefined,
): FmUsage | undefined {
  if (!more) return sum;
  if (!sum) return more;
  const added: FmUsage = { ...sum };
  for (const key of ["input", "output", "cacheRead", "cacheWrite", "reasoning"] as const) {
    if (more[key] !== undefined) added[key] = (sum[key] ?? 0) + more[key];
  }
  return added;
}
