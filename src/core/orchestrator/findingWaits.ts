import type { LiveValidation } from "@shared/liveValidation";
import type { ReviewFinding } from "@shared/rigor";
import { contractChange } from "../connection/contractChanges";
import type { CrewMachines } from "../placed/crewMachines";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { InboxRow, InboxStore } from "../storage/inboxStore";
import type { TaskLink } from "../storage/taskLinkStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { waitingFindings } from "./repeatedFixes";
import { fitBriefWaits } from "./reviewBrief";

/** A review finding's waitsOn (`review-finding-waits-on.md`). */
export const REVIEW_FINDING_WAITS = contractChange("review-finding-waits-on");

/**
 * Whether a review on `deviceId` keeps a finding's waitsOn: here, or on a
 * computer that lists the change. Its report tool elsewhere drops the field,
 * so the words it is served name none (docs/delivery-rigor.md, "A finding
 * that waits on other work").
 */
export function keepsFindingWaits(
  machines: Pick<CrewMachines, "listsChange"> | undefined,
  deviceId: string | null | undefined,
): boolean {
  if (!deviceId || deviceId === LOCAL_MACHINE_ID) return true;
  return machines?.listsChange?.(deviceId, REVIEW_FINDING_WAITS) === true;
}

/**
 * The one way a fix sent before its finding waited goes again (`repeatedFixes`),
 * in the words a reviewer whose computer keeps waits is served.
 */
// i18n-exempt: served to the reviewer crewmate, stays English
export const RESEND_AFTER_WAIT =
  "A finding whose fix went before a later record of yours kept it waiting on another task's work goes to the builder as auto-fix once more at this version once that wait is over, as when that task closed or the builder showed the cause is its own; the host refuses it after that";

/**
 * A move that carried a wait on to the task doing that work, and when the
 * moved link began (`joined`) where it joined one that stood there already.
 */
type WaitMove = { at: number; from: string; to: string; joined?: number };

/**
 * The moves that carried a wait of `waiterId`'s on to the task doing that
 * work, oldest first: each keeps when its link was written and names the
 * move on the waiter's timeline (`TaskLinkWrites.moveWait`), as a replaced
 * task's and an after-merge step's handover do.
 */
function waitMoves(tasks: TaskService, waiterId: string): WaitMove[] {
  return tasks.eventsOfKinds(waiterId, ["unlinked"]).flatMap((event) => {
    const from = event.data?.fromId;
    const to = event.data?.movedTo;
    const joined = event.data?.joined;
    if (typeof from !== "string" || typeof to !== "string") return [];
    return [{ at: event.at, from, to, ...(typeof joined === "number" ? { joined } : {}) }];
  });
}

/** The tasks a wait on `from` went through by `moves` made at or after `since`, `from` first. */
function movedPath(
  moves: readonly WaitMove[],
  from: string,
  since = Number.NEGATIVE_INFINITY,
): string[] {
  const path = [from];
  for (const move of moves) if (move.at >= since && move.from === path.at(-1)) path.push(move.to);
  return path;
}

/**
 * The task a wait named by `ref` is recorded on: for `waiterId`'s own wait
 * the one its wait moved on to, as an after-merge step's handover moves it
 * with no replacement, and the one that replaced a task to carry its work
 * (INF-1826) - one step at a time, in whatever order they came, the wait's
 * own move first at each task, since a replacement written after the wait
 * left a task moved nothing of it. A report's `waits_on` and a review
 * finding's `waitsOn` both resolve through it.
 */
export function waitTarget(
  tasks: TaskService,
  ref: string,
  waiterId?: string,
): { named: TaskRecord; carrier: TaskRecord } | undefined {
  const named = tasks.resolve(ref);
  if (!named) return undefined;
  const moves = waiterId === undefined ? [] : waitMoves(tasks, waiterId);
  let carrier = named;
  for (const seen = new Set<string>(); !seen.has(carrier.id); ) {
    seen.add(carrier.id);
    const moved = tasks.get(movedPath(moves, carrier.id).at(-1) ?? carrier.id) ?? carrier;
    const replaced = tasks.graph.linksFrom(moved.id).find((link) => link.type === "replaced-by");
    carrier = (replaced && tasks.get(replaced.toId)) || moved;
  }
  return { named, carrier };
}

/** A `blocks` link a review's record wrote: the task it waits on and when the graph wrote it. */
export type LinkedWait = { task: string; at: number };

/**
 * The `blocks` links into `ownerId` that a review's records wrote (`made`)
 * and that stand now as theirs alone: each followed through the moves that
 * carried its wait on to the task doing that work (`waitMoves`), and matched
 * by when it was written, so a link anyone wrote again since is not one of
 * them, nor one a writer named again since, as a builder's report does
 * (`TaskDelivery.waitClaims`), nor one another wait joined on its way
 * unless that wait was the records' alone too.
 */
export function madeWaitLinks(
  tasks: TaskService,
  ownerId: string,
  made: readonly LinkedWait[],
): TaskLink[] {
  if (!made.length) return [];
  const moves = waitMoves(tasks, ownerId);
  const claims = tasks.get(ownerId)?.delivery?.waitClaims ?? [];
  const links = tasks.graph.linksTo(ownerId).filter((link) => link.type === "blocks");
  // Where `wait` stood just before the move at `index`.
  const stood = (wait: LinkedWait, index: number) =>
    movedPath(moves.slice(0, index), wait.task, wait.at).at(-1);
  const alone = (wait: LinkedWait, seen: readonly LinkedWait[]): boolean => {
    const path = movedPath(moves, wait.task, wait.at);
    if (claims.some((claim) => claim.at >= wait.at && path.includes(claim.task))) return false;
    return moves.every((move, index) => {
      if (move.joined === undefined || move.at < wait.at || stood(wait, index) !== move.to)
        return true;
      const origin = made.find(
        (other) => other.at === move.joined && stood(other, index) === move.from,
      );
      return origin !== undefined && (seen.includes(origin) || alone(origin, [...seen, origin]));
    });
  };
  return made.flatMap((wait) => {
    const id = movedPath(moves, wait.task, wait.at).at(-1);
    const link = links.find(
      (candidate) => candidate.fromId === id && candidate.createdAt === wait.at,
    );
    return link && alone(wait, [wait]) ? [link] : [];
  });
}

/**
 * The waits a reviewer's newest record keeps (`own`, its records oldest
 * first) of builder `builderId`'s, each on the task carrying that work now
 * (`waitTarget`) and with when it began: the first record of the reviewer's
 * unbroken run that kept the same finding waiting on the same task. Its
 * builder hears of a wait once, when it begins, so one the reviewer drops
 * and names again is told again ("A finding that waits on other work").
 */
export function keptWaits(
  tasks: TaskService,
  builderId: string,
  own: readonly Pick<LiveValidation["reviews"][number], "findings" | "at">[],
): { finding: ReviewFinding; carrier: TaskRecord; since: number }[] {
  const newest = own.at(-1);
  if (!newest) return [];
  const carrierOf = (finding: ReviewFinding | undefined) =>
    finding?.waitsOn ? waitTarget(tasks, finding.waitsOn, builderId)?.carrier : undefined;
  return waitingFindings(newest.findings).flatMap((finding) => {
    const carrier = carrierOf(finding);
    if (!carrier) return [];
    let since = newest.at;
    for (const entry of own.slice(0, -1).toReversed()) {
      const earlier = waitingFindings(entry.findings).find((kept) => kept.id === finding.id);
      if (carrierOf(earlier)?.id !== carrier.id) break;
      since = entry.at;
    }
    return [{ finding, carrier, since }];
  });
}

/**
 * The lane row that carried `taskId`'s brief, as its `briefed` receipt names
 * it (`TaskService.recordBrief`): the one row its rewording (`fitWaitWords`)
 * and a new conversation's recovery of its brief (`CrewTurns`) read as the brief.
 */
export function briefRowOf(
  tasks: Pick<TaskService, "eventsOfKinds">,
  taskId: string,
): number | undefined {
  const row = tasks.eventsOfKinds(taskId, ["briefed"]).at(-1)?.data?.row;
  return typeof row === "number" ? row : undefined;
}

/**
 * A brief row's words: a prose row's text, or the words a brief with the
 * captain's pictures rides in beside them (`withAttachmentsKept`).
 */
export function briefWords(row: InboxRow | undefined): string | undefined {
  if (!row?.facts) return row?.text;
  return row.facts.kind === "attachments-kept" && typeof row.facts.guidance === "string"
    ? row.facts.guidance
    : undefined;
}

/**
 * `row` carrying brief words `words` in place of its own, its pictures and
 * everything else kept; unchanged when no turn took it yet is not so
 * (`InboxStore.revise`).
 */
export function reviseBriefWords(
  inbox: Pick<InboxStore, "revise">,
  row: InboxRow,
  words: string,
): InboxRow {
  const facts =
    row.facts?.kind === "attachments-kept" ? { ...row.facts, guidance: words } : undefined;
  const body = facts ? { facts, ...(row.ways ? { ways: row.ways } : {}) } : words;
  if (!inbox.revise(row.id, body)) return row;
  return facts ? { ...row, facts } : { ...row, text: words };
}

/**
 * A reviewer's card and reread handoffs, and its brief row (`brief`,
 * `briefRowOf`) when it is delivered again, with or without the captain's
 * pictures (`briefWords`), worded for the computer that takes them, at
 * delivery (`keeps`, `keepsFindingWaits`): its build may have changed since
 * they were queued. The brief opens with the review's saved one, whose rule
 * lines it keeps (`TaskDelivery.briefRuleLines`). A row reworded keeps its
 * place (`InboxStore.revise`); one a turn already holds stays as it is.
 */
export function fitWaitWords(
  inbox: Pick<InboxStore, "revise">,
  rows: readonly InboxRow[],
  keeps: boolean,
  brief?: { row: number; ruleLines: readonly number[] },
): InboxRow[] {
  return rows.map((row) => {
    const words = row.id === brief?.row ? briefWords(row) : undefined;
    if (words !== undefined) {
      const fitted = fitBriefWaits(words, keeps, brief?.ruleLines ?? []);
      return fitted === words ? row : reviseBriefWords(inbox, row, fitted);
    }
    const facts = row.facts;
    if (facts?.kind !== "review-handoff" || (facts.stage !== "card" && facts.stage !== "reread"))
      return row;
    if (!facts.noWaitsOn === keeps) return row;
    const { noWaitsOn: _held, ...rest } = facts;
    const fitted = keeps ? rest : { ...rest, noWaitsOn: true as const };
    const body = { facts: fitted, ...(row.ways ? { ways: row.ways } : {}) };
    return inbox.revise(row.id, body) ? { ...row, facts: fitted } : row;
  });
}
