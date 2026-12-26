import type { Migration } from "../migration";

/**
 * Append-only contract digest stamps for crewmate and first mate sessions
 * (`session_contract_stamps`), published through `v_sessions_v1`.
 * `TaskSessionStore.recordContractStamp` is its only writer; no foreign key
 * on `tasks(id)` so the first mate's seat stamps record under `task_id = 'firstmate'`.
 * Dropping the table reverses it.
 */
export const migration: Migration = (db) => {
  // i18n-exempt: SQL, never shown
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_contract_stamps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      opened_at INTEGER NOT NULL,
      version TEXT NOT NULL,
      prompt_sha TEXT NOT NULL,
      instructions_sha TEXT,
      tools_sha TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_contract_stamps_task
      ON session_contract_stamps (task_id, opened_at);
    CREATE INDEX IF NOT EXISTS session_contract_stamps_session
      ON session_contract_stamps (task_id, session_id, opened_at);
  `);
};
