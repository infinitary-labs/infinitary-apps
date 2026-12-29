import * as m from "@shared/i18n/messages.generated";
import { useEffect } from "react";
import { useShellStore } from "../app/store";
import { Switch } from "../design";
import { SETTINGS_QUIET_TEXT, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

/**
 * Hide task browsers in Settings › Integrations (docs/task-browser.md,
 * "Hidden task browsers"). Not drawn while the organization turns task
 * browsers off, or where a home older than the setting cannot read it.
 */
export function HiddenBrowsersRow() {
  const disabled = useShellStore((s) => s.browserDisabled);
  const save = useSettingSave(() => window.infinitary.settings.getHiddenBrowsers());
  const { refresh } = save;
  useEffect(() => {
    void refresh();
  }, [refresh]);
  if (disabled || save.value === null) return null;
  const title = m.settingsTaskBrowsersHiddenTitle();
  return (
    <SettingRow
      id="hidden-browsers"
      title={title}
      description={m.settingsTaskBrowsersHiddenLead()}
      detail={
        <div style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}>
          {m.settingsTaskBrowsersHiddenNote()}
        </div>
      }
      control={
        <Switch
          aria-label={title}
          checked={save.value}
          disabled={save.saving}
          onChange={(hidden) =>
            void save.save(() => window.infinitary.settings.setHiddenBrowsers(hidden))
          }
        />
      }
      error={save.error}
    />
  );
}
