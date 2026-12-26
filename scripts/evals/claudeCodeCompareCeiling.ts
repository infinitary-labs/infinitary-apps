import { callsOf, RECORDED, type RecordedRound, recordedTrials, type SeatName, trialSeats } from "./claudeCodeCompareChange.ts";
import { COMPARE_MODEL, trialMetrics } from "./claudeCodeCompareScore.ts";
import { inputBound } from "./inputAdmission.ts";

/** The most one request that can search the web reserves: every search may read a whole window again. */
export const WEB_SEARCH_RESERVE = (() => {
  const bound = inputBound({ model: COMPARE_MODEL, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 8 }] });
  if ("refused" in bound) throw new Error(`No bound for a web search: ${bound.refused}`);
  return bound.tokens;
})();

/**
 * Whether a round's input ceiling holds the scheduled trials and one web search in the last of them.
 * The gate admits a request only while its whole bound fits, so a ceiling below that stops the round.
 */
export function ceilingReading(ceiling: number, rows: { task: string; seat: SeatName }[], round: RecordedRound = RECORDED) {
  const trials = recordedTrials(round);
  const input = (row: (typeof rows)[number]) => Math.max(0, ...trials.flatMap((trial) =>
    trial.task === row.task && trialSeats(trial).includes(row.seat)
      ? [trialMetrics({ ...trial, calls: callsOf(trial, row.seat === "firstmate" ? "firstmate" : "builder") }).inputTokens ?? 0] : []));
  const expected = rows.reduce((sum, row) => sum + input(row), 0);
  const enough = expected + WEB_SEARCH_RESERVE;
  const millions = (tokens: number) => `${(Math.ceil(tokens / 100_000) / 10).toFixed(1)}M`;
  return {
    webSearchReserve: WEB_SEARCH_RESERVE, expected, enough, holdsWebSearch: ceiling >= enough,
    says: ceiling >= enough
      ? `The ceiling holds these runs at their highest recorded input, ${millions(expected)}, and one web search, which reserves ${millions(WEB_SEARCH_RESERVE)}.`
      : `The ceiling is too low for a web search: one reserves ${millions(WEB_SEARCH_RESERVE)}, and these runs read up to ${millions(expected)} before. Set it to ${millions(enough)} or more, or a search may stop the round.`,
  };
}
