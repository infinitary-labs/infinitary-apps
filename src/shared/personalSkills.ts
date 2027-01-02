import { z } from "zod";

/**
 * A personal skill's name in the turned-off list (docs/personal-resources.md,
 * "Turning a skill off"): a skill folder's own name, or its plugin's id and
 * the skill's name. A folder name never holds a slash, so the two never meet.
 */
export function personalSkillKey(name: string, plugin?: string): string {
  return plugin === undefined ? name : `${plugin}/${name}`;
}

export const personalSkillsHiddenSchema = z.array(z.string().min(1));

/** One skill the reader would offer with the main switch on, and whether it is. */
export const personalSkillViewSchema = z.strictObject({
  name: z.string(),
  /** The id of the Claude Code plugin the skill comes from. */
  plugin: z.string().optional(),
  /** That plugin's own name, shown beside its skills. */
  pluginName: z.string().optional(),
  offered: z.boolean(),
});
export type PersonalSkillView = z.infer<typeof personalSkillViewSchema>;

// A combined key can only be sent as its two parts, or a folder request
// could address a plugin whose writes are locked by policy.
const skillKeyPart = z
  .string()
  .min(1)
  .regex(/^[^/]+$/);

/** One skill's switch: the skill, by folder name or by plugin id and name, and whether crewmates are offered it. */
export const personalSkillChangeSchema = z.strictObject({
  name: skillKeyPart,
  plugin: skillKeyPart.optional(),
  offered: z.boolean(),
});
export type PersonalSkillChange = z.infer<typeof personalSkillChangeSchema>;
