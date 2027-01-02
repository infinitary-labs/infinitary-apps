import * as m from "@shared/i18n/messages.generated";
import { type FirstMatePlace, signInRuleLegend } from "@shared/taskBrowser";
import { openSavedSignIns } from "../app/shellCommands";
import { Button } from "../design";

/**
 * One line of the Return control question (docs/task-browser.md, "Signed-in
 * sites"): what later tasks may do with the sign-in of `site`, the page's own
 * or an account signed in through.
 */
export function TaskBrowserSignInRule({
  site,
  listed,
  automatic,
  name,
  place,
  onPick,
}: {
  site: string;
  /** Settings already lists the site, so the line leads there. */
  listed: boolean;
  automatic: boolean;
  /** The radio group's, its own per line. */
  name: string;
  place: FirstMatePlace;
  onPick: (automatic: boolean) => void;
}) {
  return (
    <fieldset
      data-browser-rule=""
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-3)",
        flexWrap: "wrap",
        margin: 0,
        padding: 0,
        border: "none",
        minWidth: 0,
        fontSize: "var(--text-xs)",
        color: "var(--fg-2)",
      }}
    >
      <legend
        style={{
          float: "inline-start",
          padding: 0,
          minWidth: 0,
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {signInRuleLegend(site, place)}
      </legend>
      {(
        [
          [true, m.cardBrowserRuleAutomatic()],
          [false, m.cardBrowserRuleAsk()],
        ] as const
      ).map(([value, label]) => (
        <label
          key={label}
          data-browser-rule-option={value ? "automatic" : "ask"}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-1)",
            color: automatic === value ? "var(--fg-1)" : "var(--fg-2)",
            cursor: "pointer",
          }}
        >
          <input
            type="radio"
            name={name}
            checked={automatic === value}
            onChange={() => onPick(value)}
            style={{ margin: 0, flex: "none", accentColor: "var(--accent)" }}
          />
          {label}
        </label>
      ))}
      {listed && (
        <Button variant="ghost" size="sm" onClick={openSavedSignIns}>
          {m.cardBrowserManage()}
        </Button>
      )}
    </fieldset>
  );
}
