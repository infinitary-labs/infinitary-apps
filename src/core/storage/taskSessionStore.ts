import { randomUUID } from "node:crypto";
import { z } from "zod";
import { conversationOf } from "../session/tokenFile";
import type { AppDatabase } from "./db";
import { prepared } from "./statements";

/** One conversation, independent of the task's mutable resume pointer. */
export const taskSessionSchema = z.object({
  conversation: z.string(),
  resume_token: z.string(),
  file: z.string(),
  computer: z.string().nullable(),
  device_id: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  account_id: z.string().nullable(),
  opened_at: z.number(),
  last_at: z.number(),
  began: z.string(),
});
export type TaskSession = z.infer<typeof taskSessionSchema>;

/** Only TaskService writes this table. Resuming a conversation never adds another row. */
export class TaskSessionStore {
  constructor(private readonly db: AppDatabase) {}

  record(taskId: string, session: TaskSession): void {
    this.db
      .prepare(`
      INSERT INTO task_sessions
        (task_id, conversation, resume_token, file, computer, device_id, provider, model, account_id, opened_at, last_at, began)
      VALUES (@taskId, @conversation, @resume_token, @file, @computer, @device_id, @provider, @model, @account_id, @opened_at, @last_at, @began)
      ON CONFLICT (task_id, conversation) DO UPDATE SET
        resume_token = excluded.resume_token, file = excluded.file, computer = excluded.computer, device_id = excluded.device_id,
        provider = excluded.provider, model = excluded.model, account_id = excluded.account_id,
        last_at = MAX(task_sessions.last_at, excluded.last_at)
    `)
      .run({ taskId, ...session });
  }

  private observationTable: boolean | undefined;
  private contractStampsTable: boolean | undefined;

  private hasObservations(): boolean {
    this.observationTable ??= Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'task_session_observations'").get(),
    );
    return this.observationTable;
  }

  private hasContractStamps(): boolean {
    this.contractStampsTable ??= Boolean(
      // i18n-exempt: SQL, never shown
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_contract_stamps'").get(),
    );
    return this.contractStampsTable;
  }

  /**
   * Append-only contract digest record for `v_sessions_v1`: normalizes
   * `session_id` through `conversationOf` so no path or account id is stored,
   * and skips appending when the newest row for `(task_id, session_id)` has
   * identical `(provider, model, version, prompt_sha, instructions_sha, tools_sha)`.
   */
  recordContractStamp(taskId: string, stamp: SessionContractStamp): boolean {
    if (!this.hasContractStamps()) return false;
    const sessionId = conversationOf(stamp.session_id);
    if (!sessionId) return false;
    const fields = [
      "provider",
      "model",
      "version",
      "prompt_sha",
      "instructions_sha",
      "tools_sha",
    ] as const;
    const previous = this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `SELECT ${fields.join(", ")} FROM session_contract_stamps
         WHERE task_id = ? AND session_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(taskId, sessionId) as Pick<SessionContractStamp, (typeof fields)[number]> | undefined;
    if (previous && fields.every((field) => previous[field] === stamp[field])) return false;
    this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `INSERT INTO session_contract_stamps
        (task_id, session_id, provider, model, opened_at, version, prompt_sha, instructions_sha, tools_sha)
        VALUES (@taskId, @sessionId, @provider, @model, @opened_at, @version, @prompt_sha, @instructions_sha, @tools_sha)`,
      )
      .run({
        taskId,
        sessionId,
        provider: stamp.provider,
        model: stamp.model,
        opened_at: stamp.opened_at,
        version: stamp.version,
        prompt_sha: stamp.prompt_sha,
        instructions_sha: stamp.instructions_sha,
        tools_sha: stamp.tools_sha,
      });
    return true;
  }

  observe(taskId: string, facts: TaskSessionObservation, identity?: string): void {
    if (!this.hasObservations()) return;
    // Explicit identities restore retained history, including identical older readings.
    // A newly supplied boundary records a transition, not another copy every turn.
    if (identity === undefined) {
      const fields = [
        "conversation",
        "file",
        "computer",
        "device_id",
        "provider",
        "model",
        "account_id",
      ] as const;
      const previous = this.db
        .prepare(
          `SELECT ${fields.join(", ")} FROM task_session_observations
         WHERE task_id = ? ORDER BY seq DESC LIMIT 1`,
        )
        .get(taskId) as Pick<TaskSessionObservation, (typeof fields)[number]> | undefined;
      if (previous && fields.every((field) => previous[field] === facts[field])) return;
    }
    this.db
      .prepare(`INSERT INTO task_session_observations
      (id, task_id, conversation, file, computer, device_id, provider, model, account_id, began, observed_at)
      VALUES (@id, @taskId, @conversation, @file, @computer, @device_id, @provider, @model, @account_id, @began, @observed_at)`)
      .run({ ...facts, id: identity ?? randomUUID(), taskId });
  }

  observations(taskId: string): TaskSessionObservationRecord[] {
    if (!this.hasObservations()) return [];
    return prepared(
      this.db,
      "SELECT seq, id, task_id AS taskId, conversation, file, computer, device_id, provider, model, account_id, began, observed_at FROM task_session_observations WHERE task_id = ? ORDER BY seq",
    ).all(taskId) as TaskSessionObservationRecord[];
  }

  observation(id: string): TaskSessionObservationRecord | undefined {
    if (!this.hasObservations()) return undefined;
    return this.db
      .prepare(
        "SELECT seq, id, task_id AS taskId, conversation, file, computer, device_id, provider, model, account_id, began, observed_at FROM task_session_observations WHERE id = ?",
      )
      .get(id) as TaskSessionObservationRecord | undefined;
  }

  list(taskId: string): TaskSession[] {
    return this.db
      .prepare(`
      SELECT conversation, resume_token, file, computer, device_id, provider, model, account_id, opened_at, last_at, began
      FROM task_sessions WHERE task_id = ? ORDER BY opened_at, rowid
    `)
      .all(taskId) as TaskSession[];
  }

  /** One task's conversations, gone with a spawn that never ran. */
  deleteFor(taskId: string): void {
    this.db.prepare("DELETE FROM task_sessions WHERE task_id = ?").run(taskId);
    if (this.hasContractStamps()) {
      // i18n-exempt: SQL, never shown
      this.db.prepare("DELETE FROM session_contract_stamps WHERE task_id = ?").run(taskId);
    }
  }

  /** Every conversation, for the D-13 purge. */
  deleteAll(): void {
    this.db.prepare("DELETE FROM task_sessions").run();
    if (this.hasContractStamps()) {
      // i18n-exempt: SQL, never shown
      this.db.prepare("DELETE FROM session_contract_stamps").run();
    }
  }
}

export type SessionContractStamp = {
  session_id: string;
  provider: string | null;
  model: string | null;
  opened_at: number;
  version: string;
  prompt_sha: string;
  instructions_sha: string | null;
  tools_sha: string;
};

/** Immutable observed facts, never a reconstruction from the conversation's changing row. */
export const taskSessionObservationSchema = taskSessionSchema
  .omit({ resume_token: true, opened_at: true, last_at: true })
  .extend({ observed_at: z.number() });
export type TaskSessionObservation = z.infer<typeof taskSessionObservationSchema>;

export const taskSessionObservationRecordSchema = taskSessionObservationSchema.extend({
  id: z.string(),
  taskId: z.string(),
  seq: z.number().int(),
});
export type TaskSessionObservationRecord = z.infer<typeof taskSessionObservationRecordSchema>;
