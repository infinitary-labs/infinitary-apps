import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { useEffect } from "react";
import { Button } from "../design";
import {
  followTerminals,
  openTaskTerminal,
  tabbedTerminals,
  usePersonTerminals,
} from "../terminals/personTerminals";

/**
 * The record's Working copy row on its Info tab (docs/terminals.md, "In a
 * task's working copy"): the computer and the folder the task works in, then
 * the terminal there, one to open or the one already open. Work that runs in
 * something else says why it has none. Drawn while the task has a copy.
 */
export function RecordWorkingCopy({ detail }: { detail: TaskDetail }) {
  const copy = detail.workingCopy;
  const open = usePersonTerminals((s) =>
    tabbedTerminals(s).some(({ task }) => task?.id === detail.id),
  );
  const folder = copy?.folder;
  useEffect(() => (folder ? followTerminals() : undefined), [folder]);
  if (!copy) return null;
  const { name, runsIn } = copy;
  const none = runsIn
    ? m.terminalTaskRunsIn({ task: detail.key ?? detail.title, where: runsIn })
    : folder
      ? null
      : m.devicesRemoteOutOfReach({ name });
  return (
    <div className="row" data-record-working-copy="">
      <div className="label" data-task-fact-label="">
        {m.recordFactWorkingCopy()}
      </div>
      <div
        className="title"
        data-task-fact="working-copy"
        style={{
          display: "flex",
          alignItems: "baseline",
          columnGap: "var(--space-2)",
          flexWrap: "wrap",
        }}
      >
        {none ? (
          <span
            data-record-terminal-none=""
            style={{ color: "var(--fg-3)", fontWeight: "var(--weight-regular)" }}
          >
            {none}
          </span>
        ) : (
          <>
            <span>{name}</span>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "var(--text-xs)",
                color: "var(--fg-3)",
                overflowWrap: "anywhere",
              }}
            >
              <bdi dir="ltr">{folder}</bdi>
            </span>
            {open && (
              <span
                data-record-terminal-open=""
                style={{ color: "var(--fg-2)", fontWeight: "var(--weight-regular)" }}
              >
                {m.recordTerminalIsOpen()}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              data-record-terminal=""
              onClick={() => void openTaskTerminal(detail.id)}
            >
              {open ? m.recordTerminalShow() : m.recordTerminalOpenHere()}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
