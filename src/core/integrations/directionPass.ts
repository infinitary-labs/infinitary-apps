import { type KnowledgeDirectionRow, standsAsYes } from "@shared/knowledge";
import { EVERYWHERE_SCOPE, type KnowledgeActor, WINDOW } from "../knowledge/access";
import type { StandingDirections } from "../knowledge/directions";
import {
  type DirectionBar,
  type DirectionFacts,
  directionBar,
  type EmailStanding,
} from "../yeses/directionPasses";
import { scopeOf } from "../yeses/integrationYeses";
import type { ActionCover, OutsideCaller } from "../yeses/outsideYeses";
import type { CallWait } from "./askStore";
import type { AnsweredMail, EmailFacts, IntegrationActionSpec, IntegrationCaller } from "./binding";
import type { CallConsent } from "./callConsent";
import type { IntegrationRow as Row } from "./connectionNames";
import { type InsideJobModels, switchStays } from "./decideInTime";
import type { DirectionEmails } from "./directionEmails";
import { DIRECTION_YES_USE, judgeDirection } from "./directionYes";
import { addressesIn, addressesOfInput, automaticAddress, oneAddress } from "./emailAddresses";

/**
 * A call that names a direction the person confirmed as its yes
 * (docs/integrations.md, "A direction as the yes"): this gathers the facts
 * the app checks (`directionBar`), reads the email a reply answers, asks the
 * decision model (`judgeDirection`), and checks every fact again once it
 * answered, so a direction paused or a switch turned off meanwhile lets
 * nothing run. The integrations service runs the call.
 */

/** What the pass reads of the service. */
export type DirectionHost = {
  models: () => InsideJobModels;
  directions: Pick<StandingDirections, "standing">;
  emails: DirectionEmails;
  /** The personal workspace's project id, where the person's own panels live. */
  personal?: (() => string | undefined) | undefined;
  consent: CallConsent;
  /** The project a task is in; null or absent for work tied to none. */
  projectOf?: ((taskId: string) => string | null) | undefined;
  declined: (taskId: string, ref: string, action: string) => boolean;
  /** The ask on which this same call already waits for the person or runs on their click; for a panel, also its held or declined one. */
  waits: () => CallWait | undefined;
  /** The connection and action as the caller reaches them now, or undefined once either changed. */
  now: () => Promise<{ row: Row; spec: IntegrationActionSpec } | undefined>;
  /** Read the email a reply answers through the connection's own read, or undefined when it cannot be without asking. */
  readMail: (answers: NonNullable<EmailFacts["answers"]>) => Promise<AnsweredMail | undefined>;
};

/** One call that names a direction, as the service resolved it. */
export type NamedCall = {
  caller: IntegrationCaller;
  row: Row;
  name: string;
  spec: IntegrationActionSpec;
  input: unknown;
  /** The one check's answer without the direction. */
  covered: ActionCover;
  /** The direction's id, as the caller named it. */
  allowance: string;
};

/** Why the named direction let nothing run. */
export type DirectionNo =
  | DirectionBar
  | "replaces"
  | "off"
  | "not-covered"
  | "unsure"
  | "too-long"
  | "no-answer"
  | "changed";

/** The direction a call passed on, and the connection and action it runs as. */
export type DirectionPass = {
  direction: KnowledgeDirectionRow;
  row: Row;
  spec: IntegrationActionSpec;
};

/**
 * The standing direction the caller works under by this id; a panel works
 * under those for everywhere and those of the personal workspace it lives in.
 */
function directionOf(host: DirectionHost, call: NamedCall): KnowledgeDirectionRow | undefined {
  const { caller } = call;
  const actor: KnowledgeActor =
    caller.kind === "task"
      ? { kind: "crewmate", taskId: caller.taskId, repoId: host.projectOf?.(caller.taskId) ?? "" }
      : WINDOW;
  const id = call.allowance.trim().replace(/^d:/, "");
  const row = host.directions.standing(actor).find((entry) => entry.id === id);
  if (caller.kind !== "panel" || row === undefined) return row;
  return row.scope === EVERYWHERE_SCOPE || row.scope === host.personal?.() ? row : undefined;
}

/** Whether the call deletes something, or the app cannot tell that it does not. */
export function removes(spec: IntegrationActionSpec, input: unknown): boolean {
  if (spec.destructive || scopeOf(spec, input).place?.removes) return true;
  if (spec.removes === undefined) return true;
  return spec.removes !== false && spec.removes(input);
}

/** The email the call would send: none, whom it goes to, or addresses the app cannot read. */
export function emailOf(spec: IntegrationActionSpec, input: unknown): EmailFacts | undefined {
  if (spec.effect === "reads" || spec.email === false) return undefined;
  if (spec.email) return spec.email(input);
  const { to, unclear } = addressesOfInput(input);
  return to.length > 0 || unclear
    ? { to, ...(unclear ? { unread: true as const } : {}) }
    : undefined;
}

/**
 * How an email stands under a direction's words: each address it goes to is
 * the one person it answers, or is written whole in the direction.
 */
export function emailStanding(
  email: EmailFacts,
  words: string,
  answered: AnsweredMail | "unread" | undefined,
  left: number,
): EmailStanding {
  const to = email.to.map(oneAddress);
  if (email.unread || to.length === 0 || to.some((address) => address === undefined))
    return { problem: "recipient", left };
  const sender = typeof answered === "object" ? oneAddress(answered.from) : undefined;
  if (to.some((address) => automaticAddress(address ?? ""))) return { problem: "automatic", left };
  if (answered === "unread") return { problem: "unread", left };
  if (answered && (answered.automatic || !sender || automaticAddress(sender)))
    return { problem: "automatic", left };
  const named = addressesIn(words);
  const known = (address: string | undefined) =>
    address !== undefined && (named.has(address) || (address === sender && !answered?.own));
  return to.every(known) ? { left } : { problem: "recipient", left };
}

/**
 * Whether the named direction lets this call run now; a `take`n place for an
 * email is never given back. A call that already waits on a card answers
 * that ask instead, before anything is read and again once the model
 * answered: a pass beside it would let the same call run twice.
 */
export async function passOnDirection(
  host: DirectionHost,
  call: NamedCall,
): Promise<DirectionPass | { no: DirectionNo } | { waits: CallWait }> {
  const { spec, input, covered } = call;
  const held = host.waits();
  if (held !== undefined) return { waits: held };
  const first = host.consent.outside(call.caller);
  const direction = directionOf(host, call);
  const email = emailOf(spec, input);
  let mail: AnsweredMail | "unread" | undefined;
  const bar = (
    at: { row: Row; spec: IntegrationActionSpec },
    caller: OutsideCaller,
    row: KnowledgeDirectionRow | undefined,
  ): DirectionBar | undefined => {
    const facts: DirectionFacts = {
      stands: row !== undefined && standsAsYes(row),
      declined: caller.kind === "task" && host.declined(caller.taskId, at.row.ref, at.spec.name),
      removes: removes(at.spec, input),
      ...(email && row
        ? { email: emailStanding(email, row.text, mail, host.emails.left(row.id)) }
        : {}),
    };
    return directionBar(at.spec.effect, covered, caller, facts);
  };
  const models = host.models();
  // Every fact that needs no reading of the mailbox, before anything is read there.
  const early = bar(call, first, direction);
  if (early && !(early === "recipient" && email?.answers)) return { no: early };
  if (!direction) return { no: "not-standing" };
  if (!models.allowsUse(DIRECTION_YES_USE)) return { no: "off" };
  const stays = switchStays(models, DIRECTION_YES_USE);
  if (email?.answers) {
    mail = (await host.readMail(email.answers)) ?? "unread";
    const read = bar(call, host.consent.outside(call.caller), directionOf(host, call));
    if (read) return { no: read };
  }
  const answer = await judgeDirection(
    models,
    stays,
    call.caller.kind === "task" ? call.caller.taskId : undefined,
    {
      direction: direction.text,
      appliesTo: direction.scopeName,
      service: call.name,
      action: spec.name,
      actionDoes: spec.description,
      request: JSON.stringify(input),
      ...(mail && mail !== "unread" ? { answers: mail } : {}),
    },
  );
  if (answer !== "covered") return { no: answer === "none" ? "no-answer" : answer };
  // The answer took seconds: every fact is read again, and the words judged are the words that stand.
  const at = await host.now();
  if (!at) return { no: "changed" };
  const meanwhile = host.waits();
  if (meanwhile !== undefined) return { waits: meanwhile };
  if (!stays()) return { no: "off" };
  const caller = host.consent.outside(call.caller);
  const still = directionOf(host, call);
  if (caller.kind === "task" && first.kind === "task" && caller.mode !== first.mode)
    return { no: "mode" };
  if (still?.revision !== direction.revision || still.text !== direction.text)
    return { no: "not-standing" };
  const late = bar(at, caller, still);
  if (late) return { no: late };
  if (email && !host.emails.take(still.id)) return { no: "limit" };
  return { direction: still, ...at };
}

/** Why the named direction did not let the call run, as the answer that asks says it. */
export function directionNoWords(allowance: string, no: DirectionNo): string {
  // i18n-exempt: served to the agent as a tool answer, never shown
  return ` ${allowance} did not let it run: ${NO_WORDS[no]}.`;
}

// i18n-exempt: served to the agent as a tool answer, never shown
const NO_WORDS: Record<DirectionNo, string> = {
  reader: "no direction lets an unsafe data reader's call run",
  panel: "a direction lets only the captain's own panels' calls run",
  mode: "the crew's mode keeps this call for the captain, whatever direction it names",
  answers: "this task was told to change nothing",
  declined: "the captain said Not now to this action on this task",
  "not-standing":
    "no direction by that id that you work under is confirmed by the captain and standing",
  removes: "a deletion always asks, and so does an action that does not say it deletes nothing",
  recipient:
    "an email goes only to the person it answers, or to an address written whole in the direction",
  automatic: "no email goes to an automatic sender or a mailing list, or answers one",
  unread:
    "the app cannot read the email it answers unless the captain is asked first; once they let the service always allow reading it, in the service's own question or settings, it can",
  limit: "that direction has sent the most emails it may in one day",
  replaces: "a call that takes the place of a waiting one waits there for the captain",
  off: "the captain has not turned on Settings → Intelligence's use of a decision model for it",
  "not-covered": "a decision model read its words as not covering this exact call",
  unsure: "a decision model could not tell whether its words cover this exact call",
  "too-long": "the call or the email it answers is too long to be judged whole",
  "no-answer": "no decision model answered in time",
  changed: "the connection or the action changed meanwhile",
};
