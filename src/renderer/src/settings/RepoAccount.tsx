import type { ForgesView } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import type { RepoView } from "@shared/repos";
import { useEffect, useState } from "react";

/**
 * The GitHub account that acts for a repository: its pull requests,
 * checks, HTTPS git and Commits as (`docs/forge.md`, "Several accounts on a
 * host"). Drawn only for a GitHub repository whose host has two or more
 * accounts signed in; the app picked the one that can push to it, and a
 * person may pick another here.
 */
export function useRepoAccount(repo: Pick<RepoView, "origin" | "host">) {
  const [forges, setForges] = useState<ForgesView | null>(null);
  useEffect(() => {
    let live = true;
    void window.infinitary.forges.list().then((next) => live && setForges(next));
    const off = window.infinitary.forges.onChange((next) => live && setForges(next));
    return () => {
      live = false;
      off();
    };
  }, []);
  // The registry has already resolved the host, SSH aliases and Enterprise servers included.
  const host = repo.host?.kind === "github" ? repo.host.name : undefined;
  const [owner, name] = (repo.origin ?? "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .slice(-2);
  if (!forges || !host || !owner || !name) return null;
  const accounts = forges.signIns.filter((row) => row.host === host && row.login);
  if (accounts.length < 2) return null;
  const fullName = `${owner}/${name}`;
  const saved = forges.repoAccounts?.[host]?.[fullName.toLowerCase()];
  const current =
    accounts.find((row) => row.login?.toLowerCase() === saved?.toLowerCase()) ?? accounts[0];
  return {
    logins: accounts.map((row) => row.login as string),
    value: current?.login ?? "",
    choose: (login: string) => void window.infinitary.forges.setRepoAccount(host, fullName, login),
  };
}

export function RepoAccountControl({
  account,
}: {
  account: NonNullable<ReturnType<typeof useRepoAccount>>;
}) {
  return (
    <select
      aria-label={m.settingsProjectsAccountLabel()}
      className="fm-runs-on"
      data-repo-account=""
      value={account.value}
      onChange={(event) => account.choose(event.target.value)}
    >
      {account.logins.map((login) => (
        <option key={login} value={login}>
          {login}
        </option>
      ))}
    </select>
  );
}
