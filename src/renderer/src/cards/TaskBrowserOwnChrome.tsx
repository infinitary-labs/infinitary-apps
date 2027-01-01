import * as m from "@shared/i18n/messages.generated";
import type { TaskBrowserChrome } from "@shared/taskBrowser";
import { useState } from "react";

/**
 * The Browser tab's two pieces for the captain's own Chrome
 * (docs/task-browser.md, "The person's own Chrome"): what stands in the
 * page's place while they hold its tab there, and whether later tasks ask
 * before they use a site that asks first.
 */

export function OwnChromeHeld({ computer }: { computer: string }) {
  return (
    <div
      data-browser-chrome-held=""
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "var(--space-6)",
        textAlign: "center",
        fontSize: "var(--text-base)",
        color: "var(--fg-1)",
        background: "var(--bg-1)",
      }}
    >
      {m.cardBrowserChromeHeldPage({ computer })}
    </div>
  );
}

export function OwnChromeRule({
  taskId,
  rule,
  computer,
  height,
  off,
  note,
  onRefusal,
}: {
  taskId: string;
  rule: NonNullable<TaskBrowserChrome["rule"]>;
  /** The computer whose Chrome it is, and which keeps the list. */
  computer: string;
  height: number;
  /** Why changes are off. */
  off: string | null;
  note: string | undefined;
  onRefusal: (words: string | null) => void;
}) {
  /** The pick as pressed, drawn before the browser says it back. */
  const [picked, setPicked] = useState<boolean | null>(null);
  const asks = picked ?? rule.asks;
  const pick = async (ask: boolean) => {
    onRefusal(null);
    setPicked(ask);
    const made = await window.infinitary.browser
      .changeOwnChrome({ kind: "ask-first", site: rule.site, ask }, { taskId })
      .catch(() => ({ ok: false as const, text: m.settingsSaveFailed() }));
    if (made.ok) return;
    setPicked(null);
    onRefusal(made.text);
  };
  const legend = m.cardBrowserChromeRule({ site: rule.site, computer });
  return (
    <fieldset
      data-browser-chrome-rule={rule.site}
      disabled={off !== null}
      title={note}
      style={{
        margin: 0,
        display: "flex",
        alignItems: "center",
        gap: "var(--space-3)",
        height,
        padding: "0 var(--space-3)",
        borderWidth: "0 0 1px",
        borderStyle: "solid",
        borderColor: "var(--line-1)",
        fontSize: "var(--text-sm)",
        color: "var(--fg-2)",
        flexShrink: 0,
        minWidth: 0,
      }}
    >
      <legend
        title={legend}
        style={{
          float: "inline-start",
          padding: 0,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {legend}
      </legend>
      {(
        [
          [true, m.cardBrowserRuleAsk()],
          [false, m.cardBrowserRuleAutomatic()],
        ] as const
      ).map(([ask, label]) => (
        <label
          key={label}
          data-browser-chrome-rule-option={ask ? "ask" : "automatic"}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-1)",
            whiteSpace: "nowrap",
            flexShrink: 0,
            color: asks === ask ? "var(--fg-1)" : "var(--fg-2)",
            cursor: "pointer",
          }}
        >
          <input
            type="radio"
            name={`browser-chrome-rule-${taskId}`}
            checked={asks === ask}
            onChange={() => void pick(ask)}
            style={{ margin: 0, flex: "none", accentColor: "var(--accent)" }}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
