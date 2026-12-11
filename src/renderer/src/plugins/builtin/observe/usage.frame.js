// @ts-check
/**
 * Observe's compact session usage, model table, turn usage and request lines
 * (docs/dev-observe.md, "Detail pane (read)").
 *
 * @typedef {import("@shared/observe").ObserveSessionDetail} Detail
 * @typedef {import("@shared/observe").ObserveTurn} Turn
 * @typedef {import("@shared/observe").ObserveUsageTotals} Usage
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
  if (reported === undefined || records === undefined) return "coverage unknown";
  if (reported > 0 && reported < records) return `${reported}/${records} ${unit}s`;
  return null;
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
  return null;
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
function usageLine(usage, unit = "record") {
  const parts = [];
  const records = usage.records;
  for (const [key, label] of /** @type {const} */ ([
    ["input", "in"],
    ["output", "out"],
    ["cacheRead", "cache read"],
    ["cacheWrite", "cache write"],
  ])) {
    const reported = usage.reported?.[key];
    const value = tokenValue(usage[key], reported);
    const coverage = categoryCoverage(reported, records, unit);
    parts.push(`${value} ${label}${coverage ? ` (${coverage})` : ""}`);
  }
  const priced = usage.priced;
  const coverage =
    priced === undefined || records === undefined
      ? "coverage unknown"
      : `${priced}/${records} ${unit}s priced`;
  parts.push(`Estimated ${estimate(usage.cost, priced) ?? "Not available"} (${coverage})`);
  parts.push(recordCount(records, unit));
  return parts.join(" · ");
}

/** @param {number} value
 * @param {number | undefined} reported */
function tokenValue(value, reported) {
  return reported === 0 ? "Not available" : formatTokens(value);
}

/** @param {Usage} usage */
export function sessionUsage(usage) {
  const input = tokenValue(usage.input, usage.reported?.input);
  const output = tokenValue(usage.output, usage.reported?.output);
  const unknown =
    usage.records === undefined ||
    usage.reported?.input === undefined ||
    usage.reported?.output === undefined;
  return `In ${input} · Out ${output}${unknown ? " · coverage unknown" : ""}`;
}

/** @param {Usage | import("@shared/observe").ObserveRecordedUsage} usage */
function usageCells(usage) {
  const cells = [];
  for (const key of /** @type {const} */ (["input", "output", "cacheRead", "cacheWrite"])) {
    const reported = usage.reported?.[key];
    const coverage = categoryCoverage(reported, usage.records, "record");
    cells.push(
      el("td", null, [
        reported === 0
          ? el("span", { class: "usage-missing", role: "img", "aria-label": "Not available" }, [
              "—",
            ])
          : tokenValue(usage[key], reported),
        coverage ? el("small", null, [coverage]) : null,
      ]),
    );
  }
  const priced = usage.priced;
  const cost = estimate(usage.cost, priced);
  cells.push(
    el("td", null, [
      cost ??
        el("span", { class: "usage-missing", role: "img", "aria-label": "Not available" }, ["—"]),
      el("small", null, [
        priced === undefined || usage.records === undefined
          ? "coverage unknown"
          : `${priced}/${usage.records} priced`,
      ]),
    ]),
  );
  cells.push(
    el("td", null, [
      usage.records === undefined
        ? el(
            "span",
            { class: "usage-missing", role: "img", "aria-label": "Usage record count unavailable" },
            ["—"],
          )
        : String(usage.records),
    ]),
  );
  return cells;
}

/** @param {Usage} usage */
export function modelUsage(usage) {
  const rows = [
    el("tr", { class: "usage-total" }, [
      el("th", { scope: "row" }, ["Total"]),
      ...usageCells(usage),
    ]),
  ];
  for (const model of usage.models ?? []) {
    const label =
      model.provider && model.model
        ? `${model.provider}/${model.model}`
        : (model.model ?? "Model not recorded");
    const attribution = model.model
      ? {
          served: "provider-reported",
          requested: "requested model",
          historical: "historical label; may combine models",
        }[model.attribution]
      : "attribution unknown";
    rows.push(
      el("tr", null, [
        el("th", { scope: "row" }, [label, el("small", null, [attribution])]),
        ...usageCells(model),
      ]),
    );
  }
  const template = /** @type {HTMLTemplateElement} */ (
    document.querySelector("#observe-usage-table")
  );
  const root = /** @type {HTMLElement} */ (template.content.firstElementChild);
  const region = /** @type {HTMLElement} */ (root.cloneNode(true));
  const body = /** @type {HTMLElement} */ (region.querySelector("tbody"));
  body.append(...rows);
  if (!usage.models)
    region.append(el("div", { class: "usage-coverage" }, ["Model coverage unknown"]));
  return region;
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
