// @ts-check
/**
 * Observe's transcript rows (docs/dev-observe.md, the timeline table): each
 * turn's label, tone and body, and the selected session's rows in reading
 * order.
 *
 * @typedef {import("@shared/observe").ObserveSessionSummary} Session
 * @typedef {import("@shared/observe").ObserveSessionDetail} Detail
 * @typedef {import("@shared/observe").ObserveLive} Live
 * @typedef {import("@shared/observe").ObserveTurn} Turn
 * @typedef {{ id: string, turn?: Turn, text?: string, attrs?: Record<string, string> }} TranscriptRow
 */
import { el } from "./dom.frame.js";
import { formatClock } from "./format.frame.js";
import { usageFromTurn } from "./usage.frame.js";

/** @param {Turn} turn */
function turnLabel(turn) {
  if (turn.kind === "tool") return turn.toolName || "tool";
  if (turn.kind === "user") return "you";
  if (turn.kind === "op") return "op";
  if (turn.kind === "context") return "context";
  if (turn.kind === "compaction") return "compact";
  if (turn.kind === "usage") return "usage";
  if (turn.kind === "error") return "error";
  return "assistant";
}

/** @param {Turn} turn */
function turnTone(turn) {
  if (turn.kind === "error" || turn.isError) return "tone-danger";
  if (turn.kind === "user") return "tone-fg1";
  if (turn.kind === "context" || turn.kind === "op" || turn.kind === "compaction") {
    return "tone-fg3";
  }
  return "tone-fg2";
}

/** @param {Turn} turn */
function textVariant(turn) {
  if (turn.kind === "context") return " context";
  if (turn.kind === "tool") return " mono";
  return "";
}

/** @param {Turn} turn */
export function turnRow(turn) {
  const tone = turnTone(turn);
  /** @type {Node | null} */
  let body = null;
  if (turn.kind === "usage" && turn.usage) {
    body = el("div", { class: "turn-usage" }, [usageFromTurn(turn.usage)]);
  } else if (turn.text) {
    body = el(
      "div",
      { class: `turn-text${textVariant(turn)} ${tone}`, "data-observe-turn-text": "" },
      [turn.text],
    );
  }
  return el("div", { "data-observe-turn": turn.kind }, [
    el("div", { class: "turn-clock" }, [turn.at ? formatClock(turn.at) : "live"]),
    el("div", { class: "turn-main" }, [
      el("div", { class: `turn-label ${tone}` }, [turnLabel(turn)]),
      body,
    ]),
  ]);
}

/**
 * The selected session's rows in reading order: its error, why no
 * transcript can be read, the recorded turns, a word while there are none,
 * then the in-flight tools and answer.
 * @param {Session} selected
 * @param {Detail | null} current the selected session's detail, once it arrived
 * @param {TranscriptRow[]} recordedRows
 * @param {Live} live
 * @returns {TranscriptRow[]}
 */
export function transcriptRows(selected, current, recordedRows, live) {
  const transcriptNote = current ? current.transcriptNote : selected.transcriptNote;
  const hasLive = live.text.length > 0 || live.tools.length > 0;
  /** @type {TranscriptRow[]} */
  const rows = [];
  if (selected.error || selected.authFailure)
    rows.push({
      id: "error",
      attrs: { class: "error-banner" },
      text: `${selected.authFailure ? "Auth failure. " : ""}${selected.error || "The session ended with an error."}`,
    });
  if (transcriptNote)
    rows.push({
      id: "note",
      attrs: { "data-observe-transcript-note": "" },
      text: transcriptNote,
    });
  rows.push(...recordedRows);
  if (!rows.length && !hasLive)
    rows.push({
      id: "empty",
      attrs: current ? { "data-observe-empty": "" } : { "data-observe-loading": "" },
      text: current ? "No turns recorded yet." : "Loading the transcript.",
    });
  for (const tool of live.tools)
    rows.push({
      id: `live-${tool.callId}`,
      turn: {
        id: tool.callId,
        at: 0,
        kind: "tool",
        text: tool.isError ? "failed" : "running",
        toolName: tool.toolName,
        ...(tool.isError !== undefined ? { isError: tool.isError } : {}),
      },
    });
  if (live.text)
    rows.push({
      id: "live-assistant",
      turn: { id: "live-assistant", at: 0, kind: "assistant", text: live.text },
    });
  return rows;
}
