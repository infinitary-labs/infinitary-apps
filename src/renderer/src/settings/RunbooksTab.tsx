import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { RunbookView } from "@shared/runbooks";
import {
  RUNBOOK_VIEW_NOTE,
  runbookDescription,
  runbookExamples,
  runbookName,
  runbookPanelTitles,
} from "@shared/runbookWords";
import { useEffect, useRef, useState } from "react";
import { useCommandKeys } from "../app/keyHints";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { Switch } from "../design/core/Switch";
import { isView } from "../devices/viewWords";
import { RunbookViewer } from "./RunbookViewer";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingError, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

export function RunbooksTab() {
  const saved = useSettingSave(() => window.infinitary.settings.getRunbooks());
  const thisMac = useShellStore((s) => s.thisMac);
  const remote = isView(thisMac);
  const folderKeys = useCommandKeys("runbooks.open-folder");
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<RunbookView | null>(null);
  const viewed = useRef<string | null>(null);
  useEffect(() => {
    void saved.refresh();
  }, [saved.refresh]);
  const open = async (id?: string) => {
    setOpening(id ?? "personal");
    setError(null);
    try {
      if (id) await window.infinitary.settings.viewRunbook(id);
      else await window.infinitary.settings.openRunbooksFolder();
    } catch {
      setError(m.settingsRunbooksOpenFailed());
    } finally {
      setOpening(null);
    }
  };
  // Closing the viewer returns to the View button that opened it.
  useEffect(() => {
    if (viewing || !viewed.current) return;
    document
      .querySelector<HTMLElement>(`[data-setting="runbook-${viewed.current}"] button`)
      ?.focus();
    viewed.current = null;
  }, [viewing]);
  const row = (book: RunbookView) => {
    const name = runbookName(book);
    return (
      <SettingRow
        key={book.id}
        id={`runbook-${book.id}`}
        title={name}
        description={runbookDescription(book)}
        detail={
          book.panels?.length ? (
            <span data-runbook-panels="">
              {m.settingsRunbooksPanels({
                panels: formatList(runbookPanelTitles(book)),
              })}
            </span>
          ) : undefined
        }
        error={book.error}
        control={
          book.error ? null : (
            <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
              <Button
                size="sm"
                variant="secondary"
                note={RUNBOOK_VIEW_NOTE}
                aria-label={m.settingsRunbooksViewLabel({ name })}
                onClick={() => {
                  viewed.current = book.id;
                  setViewing(book);
                }}
              >
                {m.settingsRunbooksView()}
              </Button>
              <Switch
                aria-label={name}
                checked={book.enabled}
                disabled={saved.saving}
                onChange={(enabled) =>
                  void saved.save(() => window.infinitary.settings.setRunbook(book.id, enabled))
                }
              />
            </div>
          )
        }
      />
    );
  };
  const builtins = (saved.value ?? []).filter((book) => book.source === "builtin");
  const yours = (saved.value ?? []).filter((book) => book.source !== "builtin");
  if (viewing) {
    // Only this computer opens folders, and only a built-in's copy or the personal folder.
    const showInFolder =
      remote || viewing.source === "installed"
        ? undefined
        : () => void open(viewing.source === "builtin" ? viewing.id : undefined);
    return (
      <div data-runbooks>
        <RunbookViewer
          id={viewing.id}
          onBack={() => setViewing(null)}
          onShowInFolder={showInFolder}
        />
        <SettingError error={error} surface="runbooks" />
      </div>
    );
  }
  return (
    <div data-runbooks>
      <section aria-label={m.settingsRunbooksBuiltIn()}>
        <SectionLabel>{m.settingsRunbooksBuiltIn()}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          {builtins.map(row)}
        </div>
      </section>
      <section
        data-runbooks-group="yours"
        aria-label={m.settingsRunbooksYours()}
        style={{ marginTop: SECTION_GAP }}
      >
        <SectionLabel>{m.settingsRunbooksYours()}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          {yours.length ? (
            yours.map(row)
          ) : (
            <p style={{ margin: 0, color: "var(--fg-3)", fontSize: "var(--text-sm)" }}>
              {m.settingsRunbooksYoursEmpty()}
            </p>
          )}
        </div>
      </section>
      <section aria-label={m.settingsRunbooksMakeYourOwn()} style={{ marginTop: SECTION_GAP }}>
        <SectionLabel>{m.settingsRunbooksMakeYourOwn()}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
          <SettingRow
            id="runbooks-folder"
            title={m.settingsRunbooksFolder()}
            description={
              remote
                ? m.settingsRunbooksFolderRemote({ computer: thisMac.name })
                : m.settingsRunbooksFolderHere()
            }
            control={
              remote ? null : (
                <Button
                  data-runbooks-open-folder
                  variant="secondary"
                  size="sm"
                  {...folderKeys}
                  pending={opening === "personal"}
                  disabled={opening !== null}
                  onClick={() => void open()}
                >
                  {m.settingsRunbooksOpenFolder()}
                </Button>
              )
            }
          />
          <p style={{ margin: 0, color: "var(--fg-2)", fontSize: "var(--text-sm)" }}>
            {m.settingsRunbooksAsk()}
          </p>
          <ul
            style={{
              margin: 0,
              paddingInlineStart: "var(--space-5)",
              color: "var(--fg-2)",
              fontSize: "var(--text-sm)",
              display: "grid",
              gap: ROW_GAP,
            }}
          >
            {runbookExamples().map((example) => (
              <li key={example}>“{example}”</li>
            ))}
          </ul>
        </div>
      </section>
      <SettingError error={saved.error ?? error} surface="runbooks" />
    </div>
  );
}
