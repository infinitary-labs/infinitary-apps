// @ts-check
/**
 * Observe's recorded-usage lines: the totals on a row and in the header,
 * the sums by model, a turn's own usage, and what each request was
 * (docs/dev-observe.md, "Detail pane (read)").
 *
 * @typedef {import("@shared/observe").ObserveSessionDetail} Detail
 * @typedef {import("@shared/observe").ObserveTurn} Turn
 * @typedef {import("@shared/observe").ObserveUsageTotals} Usage
 * @typedef {import("@shared/observe").ObserveUsageModel} UsageModel
 * @typedef {import("@shared/observe").ObserveRecordedUsage} RecordedUsage
 */
import { el } from "./dom.frame.js";
import { formatClock, formatPause, formatTokens } from "./format.frame.js";

/**
 * A category's reporting count beside its sum: unknown when the producer
 * sent no coverage facts, and said only when some records reported it.
 * @param {number | undefined} reported
 * @param {number | undefined} records
 * @param {"record" | "request"} unit
 */
function categoryCoverage(reported, records, unit) {
  if (reported === undefined || records === undefined) return " (coverage unknown)";
  if (reported > 0 && reported < records) return ` (${reported}/${records} ${unit}s)`;
  return "";
}

/**
 * @param {number | undefined} cost
 * @param {number | undefined} priced
 */
function estimate(cost, priced) {
  if (typeof cost === "number" && cost > 0)
    return cost < 0.0001 ? "<$0.0001" : `$${cost.toFixed(4)}`;
  // A zero over priced records is a listed free price, not a missing one.
  if (cost === 0 && (priced ?? 0) > 0) return "$0.0000";
  return "Not available";
}

/**
 * @param {number | undefined} records
 * @param {"record" | "request"} unit
 */
function recordCount(records, unit) {
  if (records === undefined) return "Usage record count unavailable";
  if (unit === "request") return `${records} request${records === 1 ? "" : "s"}`;
  return `${records} usage record${records === 1 ? "" : "s"}`;
}

/**
 * Known recorded sums, not a turn count or a bill. `unit` names what
 * `records` counts: saved records, or requests where one record can hold
 * several (a summary Pi made in two calls).
 * @param {Usage | RecordedUsage} usage
 * @param {"record" | "request"} [unit]
 */
export function usageLine(usage, unit = "record") {
  const parts = [];
  const records = usage.records;
  for (const [key, label] of /** @type {const} */ ([
    ["input", "in"],
    ["output", "out"],
    ["cacheRead", "cache read"],
    ["cacheWrite", "cache write"],
  ])) {
    const reported = usage.reported?.[key];
    const value = reported === 0 ? "Not available" : formatTokens(usage[key]);
    parts.push(`${value} ${label}${categoryCoverage(reported, records, unit)}`);
  }
  const priced = usage.priced;
  const coverage =
    priced === undefined || records === undefined
      ? "coverage unknown"
      : `${priced}/${records} ${unit}s priced`;
  parts.push(`Estimated ${estimate(usage.cost, priced)} (${coverage})`);
  parts.push(recordCount(records, unit));
  return parts.join(" · ");
}

/** @param {Usage} usage */
export function recordedModelsLabel(usage) {
  if (!usage.models) return "model coverage unknown";
  if (usage.models.some((model) => !model.model)) return "model attribution incomplete";
  return `${usage.models.length} recorded model${usage.models.length === 1 ? "" : "s"}`;
}

/** @param {UsageModel} model */
function attributionOf(model) {
  if (!model.model) return "attribution unknown";
  if (model.attribution === "served") return "provider-reported";
  if (model.attribution === "requested") return "requested model";
  return "historical label; may combine models";
}

/** @param {Usage} usage */
export function modelUsage(usage) {
  if (!usage.models?.length) return null;
  return el("div", { class: "header-usage", "data-observe-model-usage": "" }, [
    "Recorded usage by model (not conversation turns):",
    ...usage.models.map((model) => {
      const label =
        model.provider && model.model
          ? `${model.provider}/${model.model}`
          : (model.model ?? "Model not recorded");
      return el("div", {}, [`${label} (${attributionOf(model)}) · ${usageLine(model)}`]);
    }),
  ]);
}

/** @param {NonNullable<Turn["usage"]>} usage */
export function usageFromTurn(usage) {
  /** @type {string[]} */
  const parts = [];
  if (usage.input !== undefined) parts.push(`${formatTokens(usage.input)} in`);
  if (usage.output !== undefined) parts.push(`${formatTokens(usage.output)} out`);
  if (usage.cacheRead) parts.push(`${formatTokens(usage.cacheRead)} cache`);
  if (usage.cacheWrite) parts.push(`${formatTokens(usage.cacheWrite)} cache write`);
  if (usage.cost !== undefined) parts.push(`$${usage.cost.toFixed(4)}`);
  return parts.join(" · ");
}

/**
 * What each Pi request was, and the turns that read the conversation again
 * after a pause, by what woke them (docs/dev-observe.md).
 * @param {NonNullable<Detail["requests"]>} requests
 */
export function requestsBlock(requests) {
  const confirmed = requests.rereadsBy.filter((slice) => !slice.possible);
  const possible = requests.rereadsBy.filter((slice) => slice.possible);
  /** @param {readonly { records: number }[]} slices */
  const count = (slices) => slices.reduce((sum, slice) => sum + slice.records, 0);
  const rereads = count(confirmed);
  const candidates = count(possible);
  /** @param {(typeof requests.rereadsBy)[number]} slice */
  const byWake = (slice) =>
    el(
      "div",
      {
        "data-observe-reread-wake": slice.wokenBy ?? "",
        "data-observe-possible": String(slice.possible),
      },
      [`${slice.wokenBy ?? "wake not recorded"} · ${usageLine(slice, "request")}`],
    );
  return el("div", { class: "header-usage", "data-observe-requests": "" }, [
    "Requests by kind (unmarked: request kind not recorded):",
    ...requests.kinds.map((slice) =>
      el("div", { "data-observe-request-kind": slice.kind }, [
        `${slice.kind} · ${usageLine(slice, slice.kind === "unmarked" ? "record" : "request")}`,
      ]),
    ),
    el("div", { "data-observe-rereads": String(rereads) }, [
      rereads === 0
        ? "No re-reads after a pause recorded."
        : `Re-reads after a pause: ${rereads}, by what woke the task:`,
    ]),
    ...confirmed.map(byWake),
    candidates === 0
      ? null
      : el("div", { "data-observe-possible-rereads": String(candidates) }, [
          `${candidates} possible re-read${candidates === 1 ? "" : "s"} after a pause (the model lists no cache lifetime; five minutes assumed), by what woke the task:`,
        ]),
    ...possible.map(byWake),
    requests.rereads.length > 0 ? el("div", null, ["Newest re-reads:"]) : null,
    ...requests.rereads.map((reread) =>
      el("div", { "data-observe-reread": "" }, [
        `${formatClock(reread.at)} · ${reread.possible ? "possible · " : ""}after ${formatPause(reread.pauseMs)} · ${reread.wokenBy ?? "wake not recorded"} · ${usageLine(reread, "request")}`,
      ]),
    ),
  ]);
}
