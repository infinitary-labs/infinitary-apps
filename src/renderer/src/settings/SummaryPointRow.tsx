import * as m from "@shared/i18n/messages.generated";
import { firstmateSummaryPointSchema, summaryPointSchema } from "@shared/summaryPoint";
import { useEffect } from "react";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { SETTINGS_QUIET_TEXT, SettingRow } from "./settingRows";
import {
  firstmateSummaryPointChoices,
  firstmateSummaryPointDescription,
  SUMMARY_POINT_WORDS,
  summaryPointChoices,
  summaryPointDescription,
  summaryPointSteps,
} from "./summaryPointWords";
import { useSettingSave } from "./useSettingSave";

/**
 * Where long conversations summarize, and the first mate's own point beside it
 * (docs/firstmate-runaway-hardening.md, "Conversation length"). Each is a
 * native select, so Tab reaches it and the arrows or a first letter pick a point.
 */
export function SummaryPointRows() {
  const shared = useSettingSave(() => window.infinitary.settings.getSummaryPoint());
  const own = useSettingSave(() => window.infinitary.settings.getFirstmateSummaryPoint());
  const { refresh: refreshShared } = shared;
  const { refresh: refreshOwn } = own;
  useEffect(() => {
    void refreshShared();
    void refreshOwn();
  }, [refreshShared, refreshOwn]);
  const ownPoint = own.value?.point ?? "shared";
  return (
    <>
      <PointRow
        id="summary-point"
        title={SUMMARY_POINT_WORDS.title}
        description={summaryPointDescription(shared.value, ownPoint !== "shared")}
        steps={summaryPointSteps(shared.value)}
        error={shared.error}
        choices={summaryPointChoices()}
        point={shared.value?.point}
        onPick={(value) => {
          const parsed = summaryPointSchema.safeParse(value);
          if (!parsed.success || parsed.data === shared.value?.point) return;
          // The core refuses only a point this build does not offer, so a
          // refusal carries no reason worth showing beyond the catalog's words.
          void shared.save(
            () =>
              window.infinitary.settings.setSummaryPoint(parsed.data).catch(() => {
                throw new Error(m.settingsSummaryPointSaveFailed());
              }),
            (now) => ({ ...now, point: parsed.data }),
          );
        }}
      />
      {/* A home without the first mate's own point refuses the read: no row. */}
      {own.value === null && own.error !== null ? null : (
        <PointRow
          id="firstmate-summary-point"
          title={SUMMARY_POINT_WORDS.firstmateTitle}
          description={firstmateSummaryPointDescription(own.value)}
          steps={summaryPointSteps(own.value)}
          error={own.error}
          choices={firstmateSummaryPointChoices()}
          point={own.value?.point}
          onPick={(value) => {
            const parsed = firstmateSummaryPointSchema.safeParse(value);
            if (!parsed.success || parsed.data === own.value?.point) return;
            void own.save(
              () =>
                window.infinitary.settings.setFirstmateSummaryPoint(parsed.data).catch(() => {
                  throw new Error(m.settingsFirstmateSummaryPointSaveFailed());
                }),
              (now) => ({ ...now, point: parsed.data }),
            );
          }}
        />
      )}
    </>
  );
}

function PointRow(props: {
  id: string;
  title: string;
  description: string;
  /** The models that charge more past this row's point, when any do. */
  steps: string | null;
  error: string | null;
  choices: { point: string | number; label: string }[];
  point: string | number | undefined;
  onPick: (value: unknown) => void;
}) {
  return (
    <SettingRow
      id={props.id}
      error={props.error}
      title={props.title}
      description={props.description}
      detail={
        props.steps ? (
          <div
            data-summary-point-steps=""
            style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}
          >
            {props.steps}
          </div>
        ) : null
      }
      control={
        <select
          aria-label={props.title}
          value={props.point === undefined ? "" : String(props.point)}
          disabled={props.point === undefined}
          onChange={(event) => props.onPick(choiceValue(event.target.value))}
          style={FIRSTMATE_SELECT_STYLE}
        >
          {props.point === undefined ? <option value="" /> : null}
          {props.choices.map((choice) => (
            <option key={String(choice.point)} value={String(choice.point)}>
              {choice.label}
            </option>
          ))}
        </select>
      }
    />
  );
}

/** An option's value is its point as text: a number of tokens, or a word. */
function choiceValue(value: string): unknown {
  return /^\d+$/.test(value) ? Number(value) : value;
}
