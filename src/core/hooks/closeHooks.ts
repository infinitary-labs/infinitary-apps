import { homedir } from "node:os";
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
function heldBy(hook: string, task: string, words: string): string {
  const end = /[.!?\u2026]$/.test(words) ? "" : ".";
  // i18n-exempt: part of the hold's text, English as every close refusal is.
  return `The hook "${hook}" kept ${task} open: ${words}${end}`;
}

export async function closeHooks(
  tasks: TaskService,
  record: TaskRecord,
  claim: Claim,
  runs: ReturnType<HomeHooks["closeRuns"]>,
  copies: string | undefined,
  cwd = homedir(),
) {
  const change = claim.change ?? record.delivery;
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
    pr_number: change?.prNumber,
    pr_url: change?.prUrl,
    head_sha: change?.headSha,
  };
  const handle = record.key || record.id;
  const answers = await Promise.all(
    runs.map(async (run) => {
      const end = await runHook(run, input, { owner: record.id, cwd, copies }).catch(
        (error: unknown) => ({ ran: false as const, why: "start" as const, detail: String(error) }),
      );
      const { answer, ref } = closeAnswer(end);
      return {
        ref,
        held: "words" in answer ? heldBy(run.name, handle, answer.words) : undefined,
      };
    }),
  );
  const externalRef = answers.find((answer) => answer.ref)?.ref;
  if (externalRef) tasks.delivery.recordChangeEvidence(record.id, { externalRef });
  const held = answers.flatMap((answer) => (answer.held ? [answer.held] : []));
  if (held.length === 0) return;
  // i18n-exempt: one text for the first mate's tool answer, the timeline and the record's line, English as every close refusal is.
  const text = `${held.join(" ")} Once that is fixed, the task can be closed as done.`;
  tasks.note(record.id, text, { actor: "host", news: true });
  return text;
}
