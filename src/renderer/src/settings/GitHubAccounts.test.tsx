import type { ForgesView } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GitHubAccounts } from "./GitHubAccounts";

/**
 * Issue 585: with two GitHub accounts signed in, Settings -> Integrations
 * lists the second under the default's row with Make default and Sign out,
 * and always offers to add another.
 */

const row = (login: string, extra?: true) => ({
  host: "github.com",
  name: "GitHub",
  login,
  state: "ok" as const,
  commitIdentity: null,
  identityRevision: "a".repeat(64),
  projects: 0,
  since: 1,
  ...(extra ? { extra } : {}),
});

const view = (signIns: ForgesView["signIns"]): ForgesView =>
  ({ signIns, hosts: [], flow: null, ended: null, repoAccounts: {} }) as unknown as ForgesView;

const draw = (signIns: ForgesView["signIns"], adding = false) =>
  renderToStaticMarkup(
    <GitHubAccounts
      forges={view(signIns)}
      host="github.com"
      name="GitHub"
      where="this computer"
      adding={adding}
      onAdd={() => {}}
    />,
  );

describe("the other GitHub accounts under a host's row", () => {
  it("lists the second account with its own actions beside the add button", () => {
    const html = draw([row("work-account"), row("home-account", true)]);
    expect(html).toContain('data-forge-account="home-account"');
    expect(html).toContain(
      m.settingsForgeMakeDefaultLabel({ login: "home-account", host: "GitHub" }),
    );
    expect(html).toContain(
      m.settingsForgeSignOutAccountLabel({ login: "home-account", host: "GitHub" }),
    );
    expect(html).toContain(m.settingsForgeAccountsLine({ login: "work-account" }));
    expect(html).toContain(m.settingsForgeAddAccount({ name: "GitHub" }));
  });

  it("offers only the add button while the host has one account, and nothing for a host with none", () => {
    const one = draw([row("work-account")]);
    expect(one).not.toContain("data-forge-account=");
    expect(one).toContain(m.settingsForgeAddAccount({ name: "GitHub" }));
    expect(draw([])).toBe("");
  });
});
