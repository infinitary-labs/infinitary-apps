import type { Migration } from "../migration";

/** Explicit source bindings outlive review history. TaskService writes them; drop the column to reverse. */
// i18n-exempt: SQL, never shown
export const migration: Migration =
  "ALTER TABLE task_permissions ADD COLUMN opened_push_heads_json TEXT;";
