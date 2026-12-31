import type { AccountView } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import type { PersonalSourceRefusalWhy } from "@shared/personalSource";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { useState } from "react";
import { Button, Input } from "../design";
import { useHereAs } from "../devices/useFirstMatePlace";
import { SettingRow } from "./GeneralTab";
import { SETTINGS_QUIET_TEXT, SettingError } from "./settingRows";

/** The line under a folder the first mate's computer refused; the unnamed refusals read as a save that failed. */
function refusalWords(why: PersonalSourceRefusalWhy): string {
  switch (why) {
    case "not-absolute":
    case "missing":
    case "not-a-folder":
      return m.settingsSubscriptionsPersonalSourceFolderMissing();
    case "unreadable":
      return m.settingsSubscriptionsPersonalSourceUnreadable();
    case "nothing-to-read":
      return m.settingsSubscriptionsPersonalSourceNothing();
    case "login-folder":
      return m.settingsSubscriptionsPersonalSourceLogin();
    case "not-claude":
      return m.settingsSaveFailed();
  }
}

/**
 * Where each Claude account reads its personal instructions, skills and
 * plugins (docs/personal-resources.md, "A folder for an account"): Home, or a
 * Claude Code folder typed by its full path. One row per Claude account of
 * the first mate's computer under the Global instructions and skills switch,
 * with one explanation above them all, which names the first mate's
 * computer in a window of another, since the folder is read there. A row names its current source and
 * opens its folder form on Change; nothing is saved until the computer
 * accepts the folder, and a refusal stays under the row with the form open.
 */
export function PersonalSourceRows({
  accounts,
  onSaved,
}: {
  accounts: readonly AccountView[];
  onSaved: () => void;
}) {
  const here = useHereAs();
  const claude = accounts.filter((account) => account.providerId === CLAUDE_PROVIDER_ID);
  if (claude.length === 0) return null;
  return (
    <>
      <div
        data-setting="personal-source-explanation"
        style={{
          padding: "10px 18px",
          fontSize: "var(--text-sm)",
          color: SETTINGS_QUIET_TEXT,
        }}
      >
        {here(m.settingsSubscriptionsPersonalSourceDescription())}
      </div>
      {claude.map((account) => (
        <PersonalSourceRow key={account.id} account={account} onSaved={onSaved} />
      ))}
    </>
  );
}

function PersonalSourceRow({ account, onSaved }: { account: AccountView; onSaved: () => void }) {
  const saved = account.personalSource ?? null;
  const [typed, setTyped] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = (typed ?? saved ?? "").trim();

  const close = () => {
    setEditing(false);
    setTyped(null);
    setError(null);
  };

  const choose = (next: string | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    void window.infinitary.accounts.setPersonalSource(account.id, next).then(
      (result) => {
        setSaving(false);
        if (result.ok) {
          close();
          onSaved();
        } else setError(refusalWords(result.why));
      },
      () => {
        setSaving(false);
        setError(m.settingsSaveFailed());
      },
    );
  };

  return (
    <SettingRow
      id={`personal-source:${account.id}`}
      title={m.settingsSubscriptionsPersonalSourceTitle({ account: account.label })}
      description={m.settingsSubscriptionsPersonalSourceReading({
        source: saved ?? m.settingsSubscriptionsPersonalSourceHome(),
      })}
      below={<SettingError error={error} />}
      control={
        editing ? (
          <form
            style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}
            onSubmit={(event) => {
              event.preventDefault();
              if (folder && folder !== saved) choose(folder);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !saving) close();
            }}
          >
            <Input
              mono
              autoFocus
              aria-label={m.settingsSubscriptionsPersonalSourceFolderLabel({
                account: account.label,
              })}
              placeholder={m.settingsSubscriptionsPersonalSourcePlaceholder()}
              value={typed ?? saved ?? ""}
              onChange={(event) => setTyped(event.target.value)}
              style={{ width: 260 }}
            />
            <Button type="submit" size="sm" disabled={!folder || folder === saved} pending={saving}>
              {m.settingsSubscriptionsPersonalSourceUseFolder()}
            </Button>
            {saved !== null && (
              <Button variant="ghost" size="sm" disabled={saving} onClick={() => choose(null)}>
                {m.settingsSubscriptionsPersonalSourceUseHome()}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={saving} onClick={close}>
              {m.settingsSubscriptionsPersonalSourceCancel()}
            </Button>
          </form>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            aria-label={m.settingsSubscriptionsPersonalSourceChangeLabel({
              account: account.label,
            })}
            onClick={() => setEditing(true)}
          >
            {m.settingsSubscriptionsPersonalSourceChange()}
          </Button>
        )
      }
    />
  );
}
