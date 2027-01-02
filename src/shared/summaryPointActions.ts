import { z } from "zod";
import type { ActionLine } from "./actions";
import {
  AUTOMATIC_SUMMARY_TOKENS,
  type FirstmateSummaryPointView,
  firstmateSummaryPointSchema,
  type SummaryPointView,
  summaryPointSchema,
} from "./summaryPoint";

/**
 * The catalog line for where conversations summarize (INF-6693): the same
 * request Settings → Intelligence sends, on the captain's ask.
 */
export const summaryPointLines = {
  "summary-point": {
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:summary-point:set",
    current: "inf:settings:summary-point:get",
    value: z.strictObject({ point: summaryPointSchema }),
    line: `Set where the crew, and the first mate unless it has its own point (firstmate-summary-point), summarize a long conversation when asked: "automatic" (${AUTOMATIC_SUMMARY_TOKENS} tokens, the first mate's own later when its crew's context is large, or below a model's first price step), 150000, 200000, 300000, 500000, or "model" for each model's own limit. A number wins over price steps; steps lists the models that charge more once a conversation reaches the point.`,
    toRequest: (v) => [v.point],
    readValue: (c) => c as SummaryPointView,
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    done: (v) =>
      v.point === "automatic"
        ? "summarize automatically"
        : v.point === "model"
          ? "summarize at each model's limit"
          : `summarize at ${v.point} tokens`,
  },
  "firstmate-summary-point": {
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:firstmate-summary-point:set",
    current: "inf:settings:firstmate-summary-point:get",
    value: z.strictObject({ point: firstmateSummaryPointSchema }),
    // i18n-exempt: served to the first mate, a model, never shown
    line: `Set where the first mate alone summarizes its long conversation when asked: the values of summary-point, or "shared" to follow summary-point again.`,
    toRequest: (v) => [v.point],
    readValue: (c) => c as FirstmateSummaryPointView,
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    done: (v) =>
      v.point === "shared"
        ? "summarize the first mate with the crew"
        : v.point === "automatic"
          ? "summarize the first mate automatically"
          : v.point === "model"
            ? "summarize the first mate at its model's limit"
            : `summarize the first mate at ${v.point} tokens`,
  },
} as const satisfies Record<string, ActionLine>;
