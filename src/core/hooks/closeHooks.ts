import { homedir } from "node:os";
import type { SettleServiceHost } from "../orchestrator/settleHost";
import type { SettleLocks } from "../orchestrator/settleLocks";
import type { InboxStore } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { HomeHooks } from "./homeHooks";
import { runHook } from "./hookRunner";
import { closeAnswer } from "./hookWire";

type Claim = {
  reason: string;
  evidence?: string;
  change?: { prNumber?: number; prUrl?: string; headSha?: string };
  carriedBy?: string;
};
export type CloseHook = (
  record: TaskRecord,
  claim: Claim,
) => Promise<string | undefined> | undefined;

/** Which hook kept a task open and its own words, ended as a sentence so the next one reads apart. */
function heldBy(hook: string, task: TaskRecord, words: string): string {
  const end = /[.!?\u2026]$/.test(words) ? "" : ".";
  // i18n-exempt: part of the hold's text, English as every close refusal is.
  return `The hook "${hook}" kept ${task.key || task.id} open: ${words}${end}`;
}

const ASKED = "close-asked:";
const ANSWERED = "close-answered:";

/** Keeps that a task's close hooks were asked; the returned call keeps that they answered. */
function keepAsk(inbox: Pick<InboxStore, "recordOnce" | "wokenNames">, taskId: string) {
  const ask = inbox.wokenNames(taskId, ASKED).length;
  inbox.recordOnce(taskId, `${ASKED}${ask}`);
  return () => inbox.recordOnce(taskId, `${ANSWERED}${ask}`);
}

type CutHost = Pick<SettleServiceHost, "tasks" | "inbox" | "notifyOp">;
type Holder = Pick<SettleLocks, "holder">;

/** How many of a task's asks no hook answered. */
const unanswered = (inbox: Pick<InboxStore, "wokenNames">, taskId: string) =>
  inbox.wokenNames(taskId, ASKED).length - inbox.wokenNames(taskId, ANSWERED).length;

/**
 * At launch: tells the first mate, once, of an open task whose hooks a quit left unanswered,
 * after `tell` says what that ask followed.
 */
export function reportCutCloses(host: CutHost, locks: Holder, tell: (taskId: string) => void) {
  for (const { id, title } of host.tasks.listLive()) {
    const cut = unanswered(host.inbox, id);
    // A task something holds now was asked in this run, so no quit cut it off.
    if (!cut || locks.holder(id)) continue;
    tell(id);
    // i18n-exempt: served to the first mate
    const outcome = `The app quit while a hook ran, before it answered (unanswered asks: ${cut}). The task is still open; closing it as done asks again.`;
    const task = { id, title };
    const facts = { kind: "settled" as const, held: true, task, chose: "close", outcome };
    host.notifyOp({ once: `close-cut:${cut}`, facts }, "agent", id);
  }
}

export async function closeHooks(
  { tasks, inbox }: { tasks: TaskService; inbox: InboxStore },
  record: TaskRecord,
  claim: Claim,
  runs: ReturnType<HomeHooks["closeRuns"]>,
  copies: string | undefined,
  cwd = homedir(),
) {
  const input = {
    hook_event_name: "TaskCompleted",
    cwd,
    task_id: record.id,
    task_subject: record.title,
    task_description: record.prompt,
    task_key: record.key,
    parent_id: record.parentId,
    blocks: tasks.graph.blocking(record.id).map((task) => task.id),
    project: record.repoId,
    external_ref: record.delivery?.externalRef ?? null,
    reason: claim.reason,
    evidence: claim.evidence ?? record.outcome,
    carried_by: claim.carriedBy,
    pr_number: claim.change?.prNumber,
    pr_url: claim.change?.prUrl,
    head_sha: claim.change?.headSha,
  };
  const answered = keepAsk(inbox, record.id);
  const answers = await Promise.all(
    runs.map(async (run) => {
      const end = await runHook(run, input, { owner: record.id, cwd, copies }).catch(
        (error: unknown) => ({ ran: false as const, why: "start" as const, detail: String(error) }),
      );
      const { answer, ref } = closeAnswer(end);
      if (ref) tasks.delivery.recordChangeEvidence(record.id, { externalRef: ref });
      const held = "words" in answer ? heldBy(run.name, record, answer.words) : undefined;
      return { ref, held };
    }),
  );
  answered();
  const externalRef = answers.find((answer) => answer.ref)?.ref;
  if (externalRef) tasks.delivery.recordChangeEvidence(record.id, { externalRef });
  const held = answers.flatMap((answer) => (answer.held ? [answer.held] : []));
  if (held.length === 0) return;
  // i18n-exempt: one text for the first mate's tool answer, the timeline and the record's line, English as every close refusal is.
  const text = `${held.join(" ")} Once that is fixed, the task can be closed as done.`;
  tasks.note(record.id, text, { actor: "host", news: true });
  return text;
}
