import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * Typed consent classification (`cards.consent`: 1 for consent cards, 0
 * otherwise), derived solely from typed card fields (`isConsentCard`) and
 * published on `v_task_events_v1`. `CardStore` (`upsert` and `setConsent`)
 * is its only writer, and once 1 the flag is sticky and never cleared to 0;
 * older rows stay null and are classified through the view's typed SQL fallback.
 * Dropping the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "cards", "consent", "INTEGER");
