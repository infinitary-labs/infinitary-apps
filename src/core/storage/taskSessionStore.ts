import { randomUUID } from "node:crypto";
import { z } from "zod";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { AppDatabase } from "./db";
import { indexedBy } from "./indexReadiness";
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

/** A conversation of a task that moved, the computer it was on and when it last ran. */
export type MovedTaskSession = {
  taskId: string;
  conversation: string;
  deviceId: string;
  ranAt: number;
};

/** A conversation that ran on another computer than the home, as `task_sessions_elsewhere` holds them. */
export const RAN_ELSEWHERE = `device_id <> '${LOCAL_MACHINE_ID}'`;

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

  private hasObservations(): boolean {
    this.observationTable ??= Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'task_session_observations'").get(),
    );
    return this.observationTable;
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

  /**
   * One provider's conversations of every task that ran on another computer
   * than the one it runs on now, each with the computer it was on. A row
   * names that computer as it was known then, the home by
   * `LOCAL_MACHINE_ID` wherever the first mate lived: it tells that a task
   * moved, never surely where a file is. So one conversation elsewhere tells
   * of a task back at the home only where `computers`, the home's list now,
   * still names that computer: any other name may be the home's own from
   * before a first mate's move.
   */
  ofMovedTasks(provider: string, computers: readonly string[]): MovedTaskSession[] {
    return prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `WITH away AS (
         SELECT task_id FROM task_sessions ${indexedBy(this.db, "task_sessions_elsewhere")}
         WHERE device_id > '' AND ${RAN_ELSEWHERE}
         UNION
         SELECT task_id FROM task_execution ${indexedBy(this.db, "task_execution_device")}
         WHERE device_id > ''
       )
       SELECT ran.task_id AS taskId, ran.conversation,
         COALESCE(ran.device_id, @here) AS deviceId, ran.last_at AS ranAt
       FROM away
       CROSS JOIN task_sessions ran ON ran.task_id = away.task_id
       LEFT JOIN task_execution runs ON runs.task_id = ran.task_id
       WHERE COALESCE(ran.provider, @provider) = @provider AND (
         COALESCE(ran.device_id, @here) <> COALESCE(runs.device_id, CASE
           WHEN ran.device_id IN (SELECT value FROM json_each(@computers)) THEN @here END)
         OR EXISTS (
           SELECT 1 FROM task_sessions other WHERE other.task_id = ran.task_id
             AND COALESCE(other.device_id, @here) <> COALESCE(ran.device_id, @here)
         )
       )`,
    ).all({
      provider,
      here: LOCAL_MACHINE_ID,
      computers: JSON.stringify(computers),
    }) as MovedTaskSession[];
  }

  /** One task's conversations, gone with a spawn that never ran. */
  deleteFor(taskId: string): void {
    this.db.prepare("DELETE FROM task_sessions WHERE task_id = ?").run(taskId);
  }

  /** Every conversation, for the D-13 purge. */
  deleteAll(): void {
    this.db.prepare("DELETE FROM task_sessions").run();
  }
}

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
