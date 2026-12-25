import * as m from "@shared/i18n/messages.generated";
import { useEffect, useRef, useState } from "react";
import { followPolicyChanges } from "../app/followPolicy";
import { Button } from "../design/core/Button";
import { AddedLines, AddedPress, RemoveAsk, updateAdded } from "./AddedItemRow";
import { PolicyLockedValue } from "./policyLock";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingError, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

/**
 * Settings, Panels' Added (docs/personal-panels.md, "Updates and
 * withdrawals"): each panel added from elsewhere with who made it, its
 * version and what Community last said of it. A panel that is stopped or
 * blocked draws on no rail, so its row is only here.
 */
export function AddedPanelGroup() {
  const saved = useSettingSave(() => window.infinitary.settings.getAddedPanels());
  const [asking, setAsking] = useState<string | null>(null);
  const focusRemove = useRef<string | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void saved.refresh();
  }, [saved.refresh]);
  useEffect(
    () => window.infinitary.plugins.personal.onSnapshot(() => void saved.refresh()),
    [saved.refresh],
  );
  useEffect(() => followPolicyChanges(() => void saved.refresh()), [saved.refresh]);
  useEffect(
    () => window.infinitary.settings.onAddedChange(() => void saved.refresh()),
    [saved.refresh],
  );
  // The question takes focus as it opens and gives it back to the row's Remove when the panel is kept.
  useEffect(() => {
    if (asking !== null) {
      rows.current?.querySelector<HTMLButtonElement>("[data-runbook-remove-confirm]")?.focus();
      return;
    }
    const id = focusRemove.current;
    focusRemove.current = null;
    if (id !== null)
      rows.current
        ?.querySelector<HTMLButtonElement>(`[data-added-remove="${CSS.escape(id)}"]`)
        ?.focus();
  }, [asking]);
  const panels = saved.value ?? [];
  if (panels.length === 0) return null;
  const reread = () => window.infinitary.settings.getAddedPanels();
  const busy = saved.saving || asking !== null;
  return (
    <section
      ref={rows}
      data-panels-added=""
      aria-label={m.settingsAddedPanels()}
      style={{ marginTop: SECTION_GAP }}
    >
      <SectionLabel>{m.settingsAddedPanels()}</SectionLabel>
      <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
        {panels.map(({ title, added, policyBlocked }) => (
          <SettingRow
            key={added.id}
            id={`added-panel-${added.id}`}
            title={title}
            description=""
            detail={<AddedLines added={added} />}
            control={
              asking === added.id ? (
                <RemoveAsk
                  name={title}
                  question={m.settingsAddedPanelRemoveAsk({ name: title })}
                  saving={saved.saving}
                  remove={() =>
                    void saved
                      .save(() => window.infinitary.settings.removeAddedPanel(added.id))
                      .finally(() => setAsking(null))
                  }
                  keep={() => {
                    focusRemove.current = added.id;
                    setAsking(null);
                  }}
                />
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
                  {policyBlocked ? (
                    <PolicyLockedValue>{m.settingsPolicyBlocked()}</PolicyLockedValue>
                  ) : null}
                  <AddedPress
                    name={title}
                    added={added}
                    disabled={busy}
                    update={() =>
                      void saved.save(async () => {
                        await updateAdded(added.id);
                        return reread();
                      })
                    }
                    turnOn={() =>
                      void saved.save(async () => {
                        await window.infinitary.settings.turnAddedOn(added.id);
                        return reread();
                      })
                    }
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    data-added-remove={added.id}
                    aria-label={m.settingsRunbooksRemoveNamed({ name: title })}
                    disabled={busy}
                    onClick={() => setAsking(added.id)}
                  >
                    {m.settingsRunbooksRemoveConfirm()}
                  </Button>
                </div>
              )
            }
          />
        ))}
      </div>
      <SettingError error={saved.error} surface="added-panels" />
    </section>
  );
}
