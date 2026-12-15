import type { ForgesView } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { Button, StatusDot } from "../design";
import { CommitsAs } from "./CommitsAs";
import { forgeRowView } from "./ForgeSection";

/**
 * The other GitHub accounts of a host, under its row in Settings ->
 * Integrations (`docs/forge.md`, "Several accounts on a host"): one line
 * each with its health, Make default and Sign out, its own Commits as, and
 * Add another account. The row above is the default account, which stays
 * where older versions keep it; each repository acts as the account that
 * can push to it, which Settings -> Projects changes.
 */
export function GitHubAccounts({
  forges,
  host,
  name,
  where,
  adding,
  onAdd,
}: {
  forges: ForgesView;
  host: string;
  name: string;
  where: string;
  adding: boolean;
  onAdd: () => void;
}) {
  const rows = forges.signIns.filter((row) => row.host === host);
  const [first, ...others] = rows;
  if (!first || first.extra) return null;
  return (
    <div data-forge-accounts={host}>
      {others.length > 0 && (
        <p className="fm-forges-identity-hint" data-forge-accounts-line="">
          {m.settingsForgeAccountsLine({ login: first.login ?? name })}
        </p>
      )}
      {others.map((row) => {
        const view = forgeRowView(row);
        const login = row.login ?? name;
        return (
          <div key={login} data-forge-account={login}>
            <div className="fm-forges-row" data-forge-account-row="">
              <StatusDot tone={view.tone} label={view.label} nativeTitle={false} />
              <span className="fm-forges-name">{login}</span>
              <span className="fm-forges-who">
                <span className="fm-forges-state" data-tone={view.reauth ? "danger" : undefined}>
                  {view.label}
                </span>
              </span>
              <span className="fm-forges-action">
                {view.reauth && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={adding}
                    data-forge-account-sign-in-again=""
                    onClick={onAdd}
                  >
                    {m.settingsForgeSignInAgain()}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={m.settingsForgeMakeDefaultLabel({ login, host: name })}
                  data-forge-account-default=""
                  onClick={() => void window.infinitary.forges.makeDefault(host, login)}
                >
                  {m.settingsForgeMakeDefault()}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={m.settingsForgeSignOutAccountLabel({ login, host: name })}
                  data-forge-account-sign-out=""
                  onClick={() => void window.infinitary.forges.signOut(host, undefined, login)}
                >
                  {m.settingsForgeSignOut()}
                </Button>
              </span>
              <span className="fm-forges-menu" />
            </div>
            <CommitsAs
              connection={row}
              login={row.login ?? undefined}
              hostName={name}
              where={where}
            />
          </div>
        );
      })}
      <div className="fm-forges-row" data-forge-account-add="">
        <span aria-hidden="true" />
        <span className="fm-forges-name" />
        <span className="fm-forges-who" />
        <span className="fm-forges-action">
          <Button variant="ghost" size="sm" disabled={adding} onClick={onAdd}>
            {m.settingsForgeAddAccount({ name })}
          </Button>
        </span>
        <span className="fm-forges-menu" />
      </div>
    </div>
  );
}
