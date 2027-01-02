import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { FEEDBACK_WORD } from "@shared/feedback";
import { skillFront } from "../pi/skillLine";
import { PERSONAL_FILE_BYTES, personalResources } from "./personalResources";
import { projectResources, projectSkillTrees, type SkillPlace } from "./projectResources";

/**
 * Skills the captain names in their own typed words (issue 1387): `/name`
 * as a message's first word names one skill, the words after it its
 * arguments; `$name` names one anywhere, as often as they like. The app
 * serves each named skill's SKILL.md whole in the crewmate's turn, so a
 * skill whose front matter keeps it from the model unasked
 * (`disable-model-invocation: true`) runs on every provider once the person
 * asks for it by name. A name matches only a skill the crewmate's session is
 * already served - the working copy's, then the person's own under Global
 * instructions and skills - so Settings and an administrator's policies still
 * decide which skills exist for it. Code is for the typed fact of a name;
 * whether the words mean to run it stays the crewmate's judgment.
 */

/** One skill named in typed words; `arguments` are the words after a leading `/name`. */
export type NamedSkill = { name: string; arguments?: string };

// Skill names as the Agent Skills format writes them: lowercase letters,
// digits and hyphens, starting with a letter. Requiring the letter keeps a
// price ($5) and a shell variable ($HOME) out.
const NAME = "[a-z](?:[a-z0-9-]*[a-z0-9])?";
const LEADING_SLASH = new RegExp(`^\\s*/(${NAME})(?=\\s|$)([\\s\\S]*)$`);
// A dollar word stands alone: nothing word-like before the sign, and the name
// ends where a character no name holds begins (`$lint,` names lint).
const DOLLAR = new RegExp(`(?<![\\w$])\\$(${NAME})(?![\\w-])`, "g");
// In a task's ask a /name may stand past the first word, since the first
// mate's copy of the captain's words may lead with its own; the typed words
// still decide which names count (`namedInBoth`).
const ANY_SLASH = new RegExp(`(?<!\\S)/(${NAME})(?![\\w/-])`, "g");

/** Typed words without their code: fenced blocks, then inline spans, never count. */
function withoutCode(text: string): string {
  return text
    .replace(/(^|\n)[ \t]*(```|~~~)[\s\S]*?(\n[ \t]*\2[^\n]*|$)/g, "$1")
    .replace(/(`+)[^`]*?\1/g, "");
}

/**
 * The skills `typed` names, each once, in the order first named. `/feedback`
 * stays the app's own command (`src/shared/feedback.ts`), never a skill.
 */
export function skillNamesIn(typed: string): NamedSkill[] {
  const text = withoutCode(typed);
  const named = new Map<string, NamedSkill>();
  const slash = LEADING_SLASH.exec(text);
  if (slash?.[1] && `/${slash[1]}` !== FEEDBACK_WORD) {
    // Code only hides names; the arguments are the words as typed, code spans included.
    const args = (LEADING_SLASH.exec(typed)?.[2] ?? "").trim();
    named.set(slash[1], { name: slash[1], ...(args ? { arguments: args } : {}) });
  }
  for (const match of text.matchAll(DOLLAR)) {
    const name = match[1];
    if (name && !named.has(name)) named.set(name, { name });
  }
  return [...named.values()];
}

/**
 * The skills of `asked` that `typed` names too, each with the arguments its
 * typed words give: a task's ask is the first mate's copy of the captain's
 * words, so only a name the captain typed counts there.
 */
export function namedInBoth(asked: string, typed: readonly string[]): NamedSkill[] {
  const inAsk = new Set(skillNamesIn(asked).map((skill) => skill.name));
  for (const match of withoutCode(asked).matchAll(ANY_SLASH)) if (match[1]) inAsk.add(match[1]);
  const found = new Map<string, NamedSkill>();
  for (const words of typed)
    for (const skill of skillNamesIn(words))
      if (inAsk.has(skill.name) && !found.has(skill.name)) found.set(skill.name, skill);
  return [...found.values()];
}

/**
 * Whether a SKILL.md's front matter keeps the skill from its model unasked.
 * Front matter that does not parse, such as a description with an unquoted
 * colon, is read line by line instead, so a broken block that says so still
 * keeps its skill out of a model's list.
 */
export function isUserOnly(text: string): boolean {
  const bare = text.replace(/^\uFEFF/, "");
  const front = skillFront(bare);
  if (!front.unparsed) return front.userOnly;
  const block = /^---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(bare)?.[1] ?? "";
  return /^disable-model-invocation:\s*["']?true["']?\s*(?:#.*)?$/im.test(block);
}

/**
 * Where a crewmate's session finds the skills it is served, as its spec
 * holds them; `elsewhere` when the session runs on another computer, whose
 * files this one cannot read.
 */
export type ServedSkillPlace =
  | (SkillPlace & { personalResources?: boolean; personalRoot?: string })
  | { elsewhere: true };

/** Why a named skill was not served. */
export type NotServedReason = "none" | "elsewhere" | "unreadable";

// i18n-exempt: served to the crewmate's model, never shown
const NOT_SERVED_WORDS: Record<NotServedReason, string> = {
  none: "no skill of that name is served to you: none of the working copy's skills has it, nor any of the user's own while Global instructions and skills is on",
  elsewhere:
    "your task runs on another computer, and the app reads named skills only on the computer the first mate lives on",
  unreadable: `its SKILL.md could not be read, or is larger than ${PERSONAL_FILE_BYTES / 1024} KB`,
};

export type ResolvedSkill =
  | { name: string; dir: string; text: string; arguments?: string }
  | { name: string; notServed: NotServedReason };

/**
 * The working copy's skills a name may match, by name: a skill folder's own
 * name, then the name its front matter gives, as Claude Code and Pi name
 * them. A name no skill folder directly under a skills folder answers is
 * looked for at any depth, as Pi finds a SKILL.md, by its front matter's name
 * or else its folder's. Every read stays inside the working copy.
 */
async function projectSkillsByName(
  place: SkillPlace,
  wanted: ReadonlySet<string>,
): Promise<Map<string, { dir: string; text: string }>> {
  const found = new Map<string, { dir: string; text: string }>();
  const add = (name: string | undefined, dir: string, text: string) => {
    if (name && !found.has(name)) found.set(name, { dir, text });
  };
  const listed = (await projectResources(place)).skills;
  for (const skill of listed) add(skill.name, skill.dir, skill.text);
  for (const skill of listed) add(skillFront(skill.text).name, skill.dir, skill.text);
  if ([...wanted].every((name) => found.has(name))) return found;
  for (const tree of (await projectSkillTrees(place)).trees)
    for (const file of tree.files) {
      if (basename(file.path) !== "SKILL.md") continue;
      const dir = join(tree.root, dirname(file.path));
      add(skillFront(file.text).name ?? basename(dir), dir, file.text);
    }
  return found;
}

/** The text of the SKILL.md in `dir`, or why it was not served. */
async function personalSkillText(dir: string): Promise<string | "unreadable"> {
  const file = join(dir, "SKILL.md");
  try {
    if ((await stat(file)).size > PERSONAL_FILE_BYTES) return "unreadable";
    return (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
  } catch {
    return "unreadable";
  }
}

/**
 * Each named skill as `place` serves it, read now: its text and folder, or
 * why not. The working copy's skills come as every client reads them
 * (`projectResources`), so one linked outside it is not served; then the
 * person's own under the opt-in, a project name winning. Plugin skills are
 * not named this way.
 */
export async function resolveNamedSkills(
  named: readonly NamedSkill[],
  place: ServedSkillPlace | undefined,
): Promise<ResolvedSkill[]> {
  if (!place || "elsewhere" in place)
    return named.map((skill) => ({
      name: skill.name,
      notServed: place ? ("elsewhere" as const) : ("none" as const),
    }));
  if (named.length === 0) return [];
  const project = await projectSkillsByName(place, new Set(named.map((skill) => skill.name)));
  const personal = place.personalResources
    ? new Map(
        personalResources(place.personalRoot, new Set(project.keys()), { none: true }).skills.map(
          (skill) => [skill.name, skill.dir] as const,
        ),
      )
    : new Map<string, string>();
  return Promise.all(
    named.map(async (skill): Promise<ResolvedSkill> => {
      const own = project.get(skill.name);
      const dir = own?.dir ?? personal.get(skill.name);
      if (!dir) return { name: skill.name, notServed: "none" };
      const text = own
        ? Buffer.byteLength(own.text) > PERSONAL_FILE_BYTES
          ? "unreadable"
          : own.text
        : await personalSkillText(dir);
      if (text === "unreadable") return { name: skill.name, notServed: "unreadable" };
      return {
        name: skill.name,
        dir,
        text,
        ...(skill.arguments ? { arguments: skill.arguments } : {}),
      };
    }),
  );
}

// i18n-exempt: served to the crewmate's model, never shown
const NAMED_SKILLS_LEAD =
  "The captain named these skills in their own typed words, so the app serves each one here whole, one kept for the user alone included. Follow each as their words ask, with your own tools and under your usual rules; do not call a Skill tool for them, since their text is below. Where a skill says to run a command, run it with your shell if it fits your task.";

// i18n-exempt: served to the crewmate's model, never shown
const PART_SKILLS_LEAD =
  "The captain named these skills in their own typed words for the whole plan this task is one part of, so the app serves each one here whole, one kept for the user alone included; the plan's other parts carry them too. Follow a skill only where your own goal calls for it, and leave the rest to the parts whose goals do. Do not call a Skill tool for them, since their text is below. Where a skill you follow says to run a command, run it with your shell if it fits your task.";

// i18n-exempt: served to the crewmate's model, never shown
const ANSWER_SKILLS_LEAD =
  "The captain named these skills in their own typed words for the work this task answers, so the app serves each one here whole, one kept for the user alone included. Your task finds an answer and changes nothing: follow a skill only as far as that allows, and where you plan the work, plan for these skills, naming the part that follows each, rather than running them. Do not call a Skill tool for them, since their text is below.";

// i18n-exempt: served to the crewmate's model, never shown
const EARLIER_SKILLS_LEAD =
  "The captain named these skills in the Crewmate tab or a card reply earlier in this task, so the app serves each one here again whole, with the arguments they gave it last. Do not redo what your task's record shows done; follow a skill again only where their words still ask for it. Do not call a Skill tool for them, since their text is below.";

/** Words split as a shell does for `$ARGUMENTS[N]` and `$N`: on spaces, keeping a quoted span whole. */
function argumentWords(args: string): string[] {
  return [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? "",
  );
}

// Claude Code's substitutions: `$ARGUMENTS[N]` and `$N` read the Nth word,
// `$ARGUMENTS` all of them.
const ARGUMENT_PLACE = /\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS|\$(\d+)(?!\d)/g;

/** A served skill's text with what Claude Code fills in: its arguments and its own folder. */
function filled(skill: Extract<ResolvedSkill, { dir: string }>): string {
  const args = skill.arguments ?? "";
  const words = argumentWords(args);
  const trimmed = skill.text.trimEnd();
  const hasPlace = new RegExp(ARGUMENT_PLACE.source).test(trimmed);
  // Replacer functions, so `$&` or `$'` in the captain's words stay as typed.
  const text = trimmed
    .replaceAll(`\${CLAUDE_SKILL_DIR}`, () => skill.dir)
    .replace(ARGUMENT_PLACE, (_place, index?: string, digit?: string) => {
      const at = index ?? digit;
      return at === undefined ? args : (words[Number(at)] ?? "");
    });
  // As Claude Code does, arguments a skill names no place for follow its text.
  return args && !hasPlace ? `${text}\n\nARGUMENTS: ${args}` : text;
}

/**
 * What a crewmate's turn carries for the skills the captain named: each
 * served one's text in its folder's tag, then one line for each name not
 * served, with the reason; undefined when nothing was named.
 */
export function namedSkillsText(
  resolved: readonly ResolvedSkill[],
  options?: { earlier?: true; lead?: "part" | "answer" },
): string | undefined {
  if (resolved.length === 0) return undefined;
  const served = resolved.filter(
    (skill): skill is Extract<ResolvedSkill, { dir: string }> => "dir" in skill,
  );
  const missing = resolved.filter(
    (skill): skill is Extract<ResolvedSkill, { notServed: NotServedReason }> =>
      "notServed" in skill,
  );
  const parts: string[] = [];
  if (served.length > 0)
    parts.push(
      options?.earlier
        ? EARLIER_SKILLS_LEAD
        : options?.lead === "part"
          ? PART_SKILLS_LEAD
          : options?.lead === "answer"
            ? ANSWER_SKILLS_LEAD
            : NAMED_SKILLS_LEAD,
      ...served.map(
        (skill) =>
          `<named_skill name=${JSON.stringify(skill.name)} folder=${JSON.stringify(skill.dir)}>\n${filled(skill)}\n</named_skill>`,
      ),
    );
  for (const skill of missing)
    parts.push(
      // i18n-exempt: served to the crewmate's model, never shown
      `The captain also named the skill ${skill.name}, which is not served: ${NOT_SERVED_WORDS[skill.notServed]}. Tell the captain so in your report, and go on with the rest of their words.`,
    );
  return parts.join("\n\n");
}
