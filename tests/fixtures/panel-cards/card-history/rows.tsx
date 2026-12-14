import type { PanelPoint, PanelReads, PanelTaskCard, SqlAnswer } from "@infinitary/contracts";
import { useEffect, useState } from "react";

/** One card line of a task's timeline, as `v_task_events_v1` names it. */
type CardLine = { taskId: string; cardId: string; title: string };

const RAISED = /"(.*)"/s;

function linesOf(answer: SqlAnswer | null): CardLine[] {
  if (!answer || "refused" in answer) return [];
  const seen = new Set<string>();
  const lines: CardLine[] = [];
  for (const row of answer.rows) {
    const cardId = typeof row.card_id === "string" ? row.card_id : null;
    if (!cardId || seen.has(cardId) || typeof row.task_id !== "string") continue;
    seen.add(cardId);
    lines.push({
      taskId: row.task_id,
      cardId,
      title: RAISED.exec(String(row.text))?.[1] ?? "",
    });
  }
  return lines;
}

/**
 * The card-history fixture's rows (tests/e2e/panel-open-card.spec.ts): every
 * card a task's timeline raised, named by its `card_id`, its state read from
 * the task's own `tasks.detail` cards, and a click that opens that card
 * through `point.openCard`.
 */
export function CardRows({ reads, point }: { reads: PanelReads; point: PanelPoint }) {
  const [answer, setAnswer] = useState<SqlAnswer | null>(null);
  const [cards, setCards] = useState<Record<string, PanelTaskCard[]>>({});
  const [said, setSaid] = useState("");
  useEffect(
    () =>
      reads.subscribe(
        "sql",
        {
          sql: "SELECT task_id, text, card_id FROM v_task_events_v1 WHERE kind = 'card_raised' ORDER BY at DESC",
        },
        setAnswer,
      ),
    [reads],
  );
  const lines = linesOf(answer);
  const taskIds = [...new Set(lines.map((line) => line.taskId))].sort().join(" ");
  useEffect(() => {
    if (!taskIds) return;
    const stops = taskIds
      .split(" ")
      .map((id) =>
        reads.subscribe("tasks.detail", { id }, (detail) =>
          setCards((now) => ({ ...now, [id]: detail.cards })),
        ),
      );
    return () => {
      for (const stop of stops) stop();
    };
  }, [reads, taskIds]);
  return (
    <div data-fixture-card-history="">
      {lines.map((line) => {
        const card = cards[line.taskId]?.find((row) => row.id === line.cardId);
        const state = !card
          ? "unknown"
          : card.state === "closed"
            ? "closed"
            : card.minimized
              ? "put aside"
              : "open";
        return (
          <button
            key={line.cardId}
            type="button"
            data-history-card={line.cardId}
            data-history-state={state}
            onClick={() =>
              void point
                .openCard(line.taskId, line.cardId)
                .then((opened) => setSaid(`${line.cardId} ${opened ? "opened" : "refused"}`))
            }
          >
            {`${line.title} (${state}${card?.ending ? `: ${card.ending}` : ""})`}
          </button>
        );
      })}
      <p data-history-said="">{said}</p>
    </div>
  );
}
