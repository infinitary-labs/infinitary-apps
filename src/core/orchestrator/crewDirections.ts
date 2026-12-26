import { createHash } from "node:crypto";
import type { SessionEvent } from "../session/session";

/**
 * The standing directions a crewmate's conversation holds (INF-2599, the
 * captain: "Send a crewmate its directions once, and again only when they
 * change"; primitives/standing-directions.md). A turn carries its project's
 * directions only when the conversation does not hold the current set: its
 * first turn, a conversation that started over, a fold that may have
 * dropped them, a change to the set, and a copy handed over that its
 * session never read. Every other turn carries none, so a notice or a nudge
 * does not repeat the whole set.
 *
 * A set that changed under a conversation still holding an older one is sent
 * as its differences only; every other case above sends it whole.
 *
 * The conversation holds a copy only once its session read the input that
 * carried it (`input_read` naming that input, or a model request beginning
 * after it was handed over), never when it is built or handed over, so a
 * turn that never reached its model sends it again: the whole set, or the
 * differences from the set last read. A conversation
 * whose folds the host cannot hear - one held on a computer outside
 * the current work major - is served the set on every turn, as before.
 *
 * A request witnesses a read only while the prompt may still be read: a
 * copy whose prompt its session gave back unread is unread again, whatever
 * requests its turn made (`returnedDirections`).
 */
export type HeldDirections = {
  /** The conversation the copy went to: its session's id, which a renewal changes. */
  conversation: string;
  /** The rendered set's digest. */
  digest: string;
  /** The digest of the input that carried it, as the session's read witness names it. */
  input: string;
  /** The session read that input. */
  read: boolean;
  /** That input came back unread, so no request witnesses it: only a read naming it does. */
  returned?: true;
};

/** Whether a turn of `conversation` carries `block`: false only when it already holds this very set. */
export function servesDirections(
  held: HeldDirections | undefined,
  conversation: string | undefined,
  block: string,
  foldsHeard: boolean,
): boolean {
  return !(
    foldsHeard &&
    conversation !== undefined &&
    held?.read === true &&
    held.conversation === conversation &&
    held.digest === sha256(block)
  );
}

/** The copy a turn handed over in `served`, unread until its session says so. */
export function handedDirections(
  conversation: string,
  block: string,
  served: string,
): HeldDirections {
  return { conversation, digest: sha256(block), input: sha256(served), read: false };
}

/** Each direction's id and the digest of its served line. */
type RuleDigests = Readonly<Record<string, string>>;

/** A conversation's standing directions, remembered one by one so a change can go alone. */
export type HeldRules = HeldDirections & {
  /** The set the last copy leaves the conversation with, once read. */
  rules: RuleDigests;
  /**
   * What the conversation holds for certain while that copy is unread. It may
   * or may not have seen the copy, so a direction the copy altered has the
   * empty digest here: sent again if current, withdrawn if gone.
   */
  certain?: RuleDigests;
};

/** A turn's copy: the text it carries, and the whole set that text leaves held. */
export type RulesTurn = { block: string; whole: string; rules: RuleDigests };

/** What `conversation` surely holds of each direction; undefined when it surely holds no set. */
export function certainRules(
  held: HeldRules | undefined,
  conversation: string | undefined,
): RuleDigests | undefined {
  if (!held || held.conversation !== conversation) return undefined;
  return held.read ? held.rules : held.certain;
}

export function ruleDigests(lines: ReadonlyArray<readonly [string, string]>): RuleDigests {
  return Object.fromEntries(lines.map(([id, line]) => [id, sha256(line)]));
}

/** The record of a copy of the directions, whole or changes, handed over in `served`. */
export function handedRules(
  held: HeldRules | undefined,
  conversation: string,
  { whole, rules }: RulesTurn,
  served: string,
): HeldRules {
  const before = certainRules(held, conversation);
  const record = { ...handedDirections(conversation, whole, served), rules };
  if (!before) return record;
  const certain = Object.fromEntries(
    Object.keys({ ...before, ...rules }).map((id) => [
      id,
      before[id] === rules[id] ? (before[id] ?? "") : "",
    ]),
  );
  return { ...record, certain };
}

/**
 * The copy that input `served` carried, once its session gave that input back unread: a prompt
 * can join a turn the client started by itself, whose own requests read as reads of it. It keeps
 * its place, so a session that names the input late still makes it held. A copy another input
 * carried stands.
 */
export function returnedDirections<Slot extends HeldDirections | undefined>(
  held: Slot,
  served: string,
): Slot {
  if (held?.input !== sha256(served)) return held;
  return { ...held, read: false, returned: true };
}

/**
 * What the conversation holds after one of its session's events: a read of
 * the input that carried the copy, or a model request after it, makes the
 * copy held; a fold forgets it, so the next turn carries the set again.
 */
export function heardDirections<Held extends HeldDirections>(
  held: Held | undefined,
  event: SessionEvent,
): Held | undefined {
  if (!held) return held;
  if (event.type === "context_compacted") return undefined;
  if (held.read) return held;
  if (event.type === "request_started") return held.returned ? held : { ...held, read: true };
  if (event.type === "input_read" && event.textSha256 === held.input)
    return { ...held, read: true };
  return held;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
