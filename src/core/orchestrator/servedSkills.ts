import { isAnswerKind } from "@shared/routingPolicy";
import { messageThroughNow } from "../askedFromTheCommand";
import {
  type NamedSkill,
  namedSkillsText,
  type ResolvedSkill,
  resolveNamedSkills,
  type ServedSkillPlace,
  skillNamesIn,
} from "../session/namedSkills";
import type { InboxRow } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { mapGuidance, type WakeBody, type WakeFacts } from "./wakes";

/**
 * Where the skills the captain named reach a crewmate (issue 1387): those a
 * task's ask kept ride its brief, which a restarted conversation reads again;
 * a Crewmate tab line's or a card reply's ride that line; and a restarted
 * conversation is served again the ones those lines named, which its brief
 * does not hold. A turn is composed on the main thread without reading a
 * file, so each tab-named skill's SKILL.md is read beforehand into the task's
 * `NamedSkillReads`: when its conversation opens and when a line naming it is
 * sent.
 */

type TabLine = Extract<WakeFacts, { kind: "crewmate-tab-line" | "thread-reply" }>;

/** Each tab-named skill as last read for the open session, by name, without arguments. */
export type NamedSkillReads = ReadonlyMap<string, ResolvedSkill>;

/** The text of the skills the task's ask kept, for its brief, read now; undefined when it kept none. */
export async function briefSkillsText(
  record: Pick<TaskRecord, "intent" | "shape"> | undefined,
  place: ServedSkillPlace | undefined,
): Promise<string | undefined> {
  const named = record?.intent?.skills ?? [];
  if (named.length === 0) return undefined;
  // A part of a plan shares the plan's skills with the other parts, and an
  // answer task, the one that writes a plan among them, changes nothing.
  const lead =
    record?.intent?.skillsFrom === "plan"
      ? ("part" as const)
      : isAnswerKind(record?.shape?.kind)
        ? ("answer" as const)
        : undefined;
  return namedSkillsText(await resolveNamedSkills(named, place), lead ? { lead } : undefined);
}

/** The skills a Crewmate tab line's or card reply's typed words name. */
export function tabLineSkills(facts: {
  words: string;
  captainText?: string;
  through?: string;
}): NamedSkill[] {
  return facts.through ? [] : skillNamesIn(facts.captainText ?? facts.words);
}

/** The Crewmate tab line or card reply a lane row carries, beneath its pictures, files or guidance mark. */
export function tabLineOf(facts: WakeFacts): TabLine | undefined {
  let line: TabLine | undefined;
  mapGuidance(facts, (inner) => {
    if (inner.kind === "crewmate-tab-line" || inner.kind === "thread-reply") line = inner;
    return inner;
  });
  return line;
}

/**
 * The words the captain typed on a Crewmate tab line, and its `through`, which its steer's
 * record keeps beside them; nothing for any other message or sender.
 */
export function tabLineTyped(
  body: WakeBody,
  byCaptain: boolean,
): Pick<TabLineWords, "captainText" | "through"> {
  if (!byCaptain || typeof body === "string" || body.facts.kind !== "crewmate-tab-line") return {};
  const { captainText, through } = body.facts;
  if (captainText === undefined) return {};
  return { captainText, ...(through ? { through } : {}) };
}

type TabLineWords = Pick<
  Extract<WakeFacts, { kind: "crewmate-tab-line" }>,
  "words" | "captainText" | "through"
>;

/** A Crewmate tab line the captain sends now, marked when their own command sent it. */
export function tabLineNow(words: string, captainText: string): TabLineWords {
  const through = messageThroughNow();
  return { words, captainText, ...(through ? { through } : {}) };
}

/**
 * Reads the skills a Crewmate tab line or card reply names into its task's open session
 * before the line is queued, so the turn that serves it finds their text
 * already read; undefined when there is nothing to read. A task with no
 * session place yet reads them as its conversation opens, so the line must
 * reach the lane without yielding first: an open that ran in between would
 * miss it.
 */
export function readTabLineSkills(
  task: { skillPlace?: ServedSkillPlace; namedSkills?: NamedSkillReads } | undefined,
  line: Parameters<typeof tabLineSkills>[0],
): Promise<void> | undefined {
  const named = tabLineSkills(line);
  const place = task?.skillPlace;
  if (!task || !place || named.length === 0) return undefined;
  return readNamedSkills(undefined, named, place).then((read) => {
    task.namedSkills = new Map([...(task.namedSkills ?? []), ...read]);
  });
}

/** `message` with the text of the skills its Crewmate tab line or card reply names, as `reads` holds them. */
export function withTabLineSkills(
  message: string,
  body: WakeBody,
  reads: NamedSkillReads | undefined,
): string {
  const skills = typeof body !== "string" ? tabLineSkillsText(body.facts, reads) : undefined;
  return skills ? `${message}\n\n${skills}` : message;
}

/**
 * Sets where an opening session reads skills and reads there the skills its
 * Crewmate tab lines and card replies named. A line sent before this open waits
 * on the lane, its steer not recorded yet; one sent during a read is read on the
 * next pass.
 */
export async function openSkillPlace(
  task: { skillPlace?: ServedSkillPlace; namedSkills?: NamedSkillReads },
  place: ServedSkillPlace,
  tabWords: () => readonly string[],
  waiting: () => readonly Pick<InboxRow, "facts">[],
): Promise<void> {
  task.skillPlace = place;
  task.namedSkills = undefined;
  const unread = () =>
    tabNames(tabWords(), waiting()).filter((skill) => !task.namedSkills?.has(skill.name));
  for (let named = unread(); named.length > 0; named = unread()) {
    const read = await readNamedSkills(undefined, named, place);
    task.namedSkills = new Map([...read, ...(task.namedSkills ?? [])]);
  }
}

/**
 * Each name the task's Crewmate tab lines and card replies named, once, in the order first
 * named: those its record keeps (`tabWords`), then those of lines still
 * waiting on its lane.
 */
export function tabNames(
  tabWords: readonly string[],
  waiting: readonly Pick<InboxRow, "facts">[],
): NamedSkill[] {
  const lines = waiting.flatMap((row) => {
    const line = row.facts && tabLineOf(row.facts);
    return line ? [tabLineSkills(line)] : [];
  });
  const names = new Map<string, NamedSkill>();
  for (const skills of [...tabWords.map(skillNamesIn), ...lines])
    for (const skill of skills) if (!names.has(skill.name)) names.set(skill.name, skill);
  return [...names.values()];
}

/** `reads` with each of `named` read now as `place` serves it. */
export async function readNamedSkills(
  reads: NamedSkillReads | undefined,
  named: readonly NamedSkill[],
  place: ServedSkillPlace | undefined,
): Promise<NamedSkillReads> {
  const next = new Map(reads);
  for (const skill of await resolveNamedSkills(
    named.map(({ name }) => ({ name })),
    place,
  ))
    next.set(skill.name, skill);
  return next;
}

/**
 * `named` as `reads` holds them, each with its own naming's arguments; a
 * name not read yet is left out rather than reported as not served.
 */
function servedText(
  named: readonly NamedSkill[],
  reads: NamedSkillReads | undefined,
  options?: { earlier?: true },
): string | undefined {
  const resolved = named.flatMap((skill): ResolvedSkill[] => {
    const read = reads?.get(skill.name);
    if (!read) return [];
    return "text" in read && skill.arguments ? [{ ...read, arguments: skill.arguments }] : [read];
  });
  return resolved.length > 0 ? namedSkillsText(resolved, options) : undefined;
}

/** The text of the skills a Crewmate tab line or card reply names, as `reads` holds them; undefined when it names none. */
export function tabLineSkillsText(
  facts: WakeFacts,
  reads: NamedSkillReads | undefined,
): string | undefined {
  const line = tabLineOf(facts);
  return line ? servedText(tabLineSkills(line), reads) : undefined;
}

/**
 * The skills a task's Crewmate tab lines and card replies named, each once in the order first
 * named, with the arguments of its latest naming, keeping only those served:
 * an unmatched name was reported on its own line already.
 */
function tabNamedSkills(
  tabWords: readonly string[],
  reads: NamedSkillReads | undefined,
): NamedSkill[] {
  const named = new Map<string, NamedSkill>();
  for (const words of tabWords)
    for (const skill of skillNamesIn(words)) {
      const earlier = named.get(skill.name);
      // A bare $name repeats a skill; it does not take back the arguments a /name gave it.
      named.set(skill.name, skill.arguments || !earlier ? skill : earlier);
    }
  return [...named.values()].filter((skill) => {
    const read = reads?.get(skill.name);
    return read !== undefined && "text" in read;
  });
}

/** Whether a lane row may carry named skills: a restart, or a Crewmate tab line or card reply however wrapped. */
export function mayNameSkills(facts: WakeFacts | undefined): boolean {
  return (
    facts !== undefined && (facts.kind === "conversation-restart" || tabLineOf(facts) !== undefined)
  );
}

/**
 * `rows` with the named skills' text on each Crewmate tab line or card reply that names
 * some, and on each restart's row the skills the task's Crewmate tab lines and card replies
 * named (`tabWords`, in the order sent), as `reads` holds them; the copies
 * are never written back.
 */
export function rowsWithNamedSkills<Row extends Pick<InboxRow, "facts">>(
  rows: readonly Row[],
  tabWords: () => readonly string[],
  reads: NamedSkillReads | undefined,
): Row[] {
  return rows.map((row) => {
    const facts = row.facts;
    if (!facts) return row;
    if (facts.kind === "conversation-restart") {
      const skills = servedText(tabNamedSkills(tabWords(), reads), reads, { earlier: true });
      return skills ? { ...row, facts: { ...facts, skills } } : row;
    }
    if (!tabLineOf(facts)) return row;
    const mapped = mapGuidance(facts, (inner) => {
      if (inner.kind !== "crewmate-tab-line" && inner.kind !== "thread-reply") return inner;
      const skills = servedText(tabLineSkills(inner), reads);
      return skills ? { ...inner, skills } : inner;
    });
    return { ...row, facts: mapped };
  });
}
