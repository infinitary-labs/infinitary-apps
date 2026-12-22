import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { LinkedText } from "./LinkedText";

/**
 * The record's Tracker row on its Info tab (docs/task-record.md): the
 * reference a close hook returned for the task. An address is a link and
 * anything else stays as written, so a reference spelled like a task key
 * here leads nowhere.
 */
export function RecordTracker({ detail }: { detail: TaskDetail }) {
  if (!detail.externalRef) return null;
  return (
    <div className="row" data-record-tracker-row="">
      <div className="label" data-task-fact-label="">
        {m.recordFactTracker()}
      </div>
      <div className="title" data-task-fact="tracker" style={{ overflowWrap: "anywhere" }}>
        <LinkedText text={detail.externalRef} plain />
      </div>
    </div>
  );
}
