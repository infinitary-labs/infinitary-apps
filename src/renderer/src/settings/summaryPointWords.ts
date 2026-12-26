import { formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  AUTOMATIC_SUMMARY_TOKENS,
  type FirstmateSummaryPoint,
  type FirstmateSummaryPointView,
  type PriceStep,
  SUMMARY_POINT_TOKENS,
  type SummaryPoint,
  type SummaryPointView,
  stepsPassed,
} from "@shared/summaryPoint";

/** Settings → Intelligence's summary point rows (`SummaryPointRow.tsx`; INF-6693). */
export const SUMMARY_POINT_WORDS = {
  get title() {
    return m.settingsSummaryPointTitle();
  },
  get firstmateTitle() {
    return m.settingsFirstmateSummaryPointTitle();
  },
} as const;

/** The select's choices in order, each with the words it shows. */
export function summaryPointChoices(): { point: SummaryPoint; label: string }[] {
  return [
    { point: "automatic", label: m.settingsSummaryPointAutomatic() },
    ...SUMMARY_POINT_TOKENS.map((tokens) => ({
      point: tokens,
      label: m.settingsSummaryPointTokens({ tokens: formatNumber(tokens) }),
    })),
    { point: "model", label: m.settingsSummaryPointModelLimit() },
  ];
}

/**
 * What the shared row says under its title: where conversations summarize.
 * `crewOnly` once the first mate has its own point, which this one no longer reaches.
 */
export function summaryPointDescription(view: SummaryPointView | null, crewOnly = false): string {
  if (!view) return m.settingsSummaryPointDescriptionUnread();
  const { point } = view;
  if (point === "automatic") {
    const tokens = formatNumber(AUTOMATIC_SUMMARY_TOKENS);
    return crewOnly
      ? m.settingsSummaryPointDescriptionCrewAutomatic({ tokens })
      : m.settingsSummaryPointDescriptionAutomatic({ tokens });
  }
  if (point === "model")
    return crewOnly
      ? m.settingsSummaryPointDescriptionCrewModelLimit()
      : m.settingsSummaryPointDescriptionModelLimit();
  const tokens = formatNumber(point);
  return crewOnly
    ? m.settingsSummaryPointDescriptionCrewTokens({ tokens })
    : m.settingsSummaryPointDescriptionTokens({ tokens });
}

/** The first mate row's choices: the shared point first, then the shared row's own. */
export function firstmateSummaryPointChoices(): {
  point: FirstmateSummaryPoint;
  label: string;
}[] {
  return [
    { point: "shared", label: m.settingsFirstmateSummaryPointShared() },
    ...summaryPointChoices(),
  ];
}

export function firstmateSummaryPointDescription(view: FirstmateSummaryPointView | null): string {
  if (!view) return m.settingsFirstmateSummaryPointDescriptionUnread();
  const { point } = view;
  if (point === "shared") return m.settingsFirstmateSummaryPointDescriptionShared();
  if (point === "automatic")
    return m.settingsFirstmateSummaryPointDescriptionAutomatic({
      tokens: formatNumber(AUTOMATIC_SUMMARY_TOKENS),
    });
  if (point === "model") return m.settingsFirstmateSummaryPointDescriptionModelLimit();
  return m.settingsFirstmateSummaryPointDescriptionTokens({ tokens: formatNumber(point) });
}

/**
 * The models on the person's accounts that charge more past the chosen
 * point, since a chosen number wins over a price step (the captain's answer
 * on INF-6693's plan); nothing when none does.
 */
export function summaryPointSteps(
  view: SummaryPointView | FirstmateSummaryPointView | null,
): string | null {
  // The first mate following the shared point passes what that row already names.
  const passed: PriceStep[] =
    view && view.point !== "shared" ? stepsPassed(view.point, view.steps) : [];
  if (passed.length === 0) return null;
  return m.settingsSummaryPointSteps({
    models: formatList(
      passed.map((step) =>
        m.settingsSummaryPointStep({ name: step.name, tokens: formatNumber(step.tokens) }),
      ),
    ),
  });
}
