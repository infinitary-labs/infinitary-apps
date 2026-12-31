import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { projectAccountNames, projectAccountRow } from "./projectAccountsWords";
import { SettingRow } from "./settingRows";
import { useProjectAccountRows } from "./useProjectAccountRows";

/**
 * The project's Account row (docs/subscriptions-tab.md, "A project's
 * Account"): which one account its work runs on, or any account its Use on
 * allows, which is the default. The menu offers only accounts whose Use on
 * includes the project. Under it, the accounts that may serve the project
 * now, or why the fixed one cannot while its work waits.
 */
export function ProjectAccounts({ projectId, account }: { projectId: string; account?: string }) {
  const { own, ownLoaded, computers } = useProjectAccountRows();
  const [error, setError] = useState<string>();
  const row = projectAccountRow(own, computers, projectId, account, ownLoaded);
  if (!row) return null;
  const allowed = projectAccountNames(own, computers, projectId);
  const choose = (key: string) => {
    setError(undefined);
    window.infinitary.projects
      .account(projectId, key === "" ? null : key)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught)),
      );
  };
  const fixed = row.fixed;
  const standing =
    fixed?.state === "removed"
      ? m.settingsProjectsAccountGone()
      : fixed?.state === "left-out"
        ? m.settingsProjectsAccountLeftOut({ account: fixed.name })
        : undefined;
  return (
    <SettingRow
      id="project-account"
      title={m.settingsProjectsAccount()}
      description={m.settingsProjectsAccountDescription()}
      detail={
        <div
          data-project-accounts=""
          style={{ fontSize: "var(--text-sm)", color: "var(--fg-1)", marginTop: 4 }}
        >
          {standing ??
            (fixed
              ? null
              : allowed
                ? allowed.length > 0
                  ? formatList(allowed)
                  : m.settingsProjectsAccountsNone()
                : null)}
          {error ? <div role="alert">{error}</div> : null}
        </div>
      }
      control={
        <select
          aria-label={m.settingsProjectsAccount()}
          value={fixed?.key ?? ""}
          onChange={(event) => choose(event.target.value)}
          style={{
            // A long account name shortens in the menu instead of crushing the row's words.
            maxWidth: "min(18rem, 45vw)",
            minWidth: 0,
            textOverflow: "ellipsis",
            fontSize: "var(--text-sm)",
            color: "var(--fg-1)",
            background: "var(--bg-2)",
            border: "1px solid var(--field-line, var(--line-1))",
            borderRadius: "var(--radius-m)",
            padding: "var(--space-2) var(--space-3)",
          }}
        >
          <option value="">{m.settingsProjectsAccountAny()}</option>
          {fixed && !row.offered.some(({ key }) => key === fixed.key) ? (
            <option value={fixed.key}>
              {m.settingsProjectsAccountOnly({ account: fixed.name })}
            </option>
          ) : null}
          {row.offered.map(({ key, name }) => (
            <option key={key} value={key}>
              {m.settingsProjectsAccountOnly({ account: name })}
            </option>
          ))}
        </select>
      }
    />
  );
}
