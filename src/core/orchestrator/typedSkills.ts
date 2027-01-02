import { namedInBoth } from "../session/namedSkills";
import type { AskRecord } from "../storage/askStore";
import type { SpawnIntent } from "./intentBrief";
import type { ActionAuthority } from "./turnSources";

/**
 * The captain's own typed words behind an action that starts or files work:
 * each message it acts on as typed in a window's message box, never words
 * spoken on a call, words sent through the person's own command, a message
 * taken back, or the files and pastes that rode
 * it (`captain_asks.captain_text` holds the box's words alone). None when the
 * action's source is not a message of theirs, such as a card's click or a
 * crewmate's report.
 */
export function captainTypedWords(
  authority: () => ActionAuthority,
  asks: readonly Pick<AskRecord, "id" | "spoken" | "takenBackAt" | "through">[],
  typedOf: (askId: string) => string | undefined,
): string[] {
  let source: ActionAuthority;
  try {
    source = authority();
  } catch {
    return [];
  }
  if (source.origin !== "captain-turn" || !source.typed || source.spoken) return [];
  return asks.flatMap((ask) => {
    // The captain's own command may be run by a script or an agent of theirs, so only words
    // typed in a window name a skill (issue 1387).
    if (ask.spoken || ask.takenBackAt !== undefined || ask.through) return [];
    const typed = typedOf(ask.id);
    return typed ? [typed] : [];
  });
}

/**
 * The intent with the skills its ask names that the captain typed too
 * (issue 1387): the first mate's copy of their words cannot name a skill
 * they never typed, so it never unlocks one kept for the user alone.
 */
export function withTypedSkills(intent: SpawnIntent, typed: readonly string[]): SpawnIntent {
  const skills = namedInBoth(intent.userWords, typed);
  return skills.length > 0 ? { ...intent, skills } : intent;
}
