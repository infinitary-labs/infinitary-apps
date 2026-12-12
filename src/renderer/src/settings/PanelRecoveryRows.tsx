import * as m from "@shared/i18n/messages.generated";
import type {
  PanelRecoveryState,
  PersonalExtensionView,
  PersonalSnapshot,
} from "@shared/personal/manifest";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, focusWithRing } from "../design";
import { ROW_GAP, SettingRow } from "./settingRows";

export function PanelRecoveryRows({ onFocusPanel }: { onFocusPanel?: (id: string) => void }) {
  const [panels, setPanels] = useState<PersonalExtensionView[]>([]);
  const previousIds = useRef<string[]>([]);
  const focusedId = useRef<string | null>(null);
  const onFocusPanelRef = useRef(onFocusPanel);
  onFocusPanelRef.current = onFocusPanel;

  useEffect(() => {
    const api = window.infinitary.plugins.personal;
    let initial = true;
    const show = ({ extensions }: PersonalSnapshot) => {
      initial = false;
      setPanels(extensions.filter((panel) => panel.recovery));
    };
    const off = api.onSnapshot(show);
    void api
      .list()
      .then((snapshot) => {
        if (initial) show(snapshot);
      })
      .catch(() => {});
    return () => {
      initial = false;
      off();
    };
  }, []);

  // Before the frame the window's lost-focus guard acts in, move focus off an unmounted row.
  useLayoutEffect(() => {
    const prev = previousIds.current;
    const ids = panels.map((panel) => panel.id);
    previousIds.current = ids;
    const gone = focusedId.current;
    if (!gone || ids.includes(gone)) return;
    focusedId.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && active.closest("[data-recovery]")) return;
    const at = prev.indexOf(gone);
    const nextIds = at >= 0 ? [...prev.slice(at + 1), ...prev.slice(0, at).reverse()] : [...ids];
    for (const candidate of nextIds) {
      const button = document.querySelector<HTMLButtonElement>(
        `[data-recovery="${CSS.escape(candidate)}"] button`,
      );
      if (button) {
        focusedId.current = candidate;
        focusWithRing(button);
        return;
      }
    }
    onFocusPanelRef.current?.(gone);
  }, [panels]);

  return (
    <>
      {panels.map(
        ({ id, title, recovery }) =>
          recovery && (
            <PanelRecoveryRow
              key={id}
              id={id}
              title={title}
              {...recovery}
              onFocusRow={() => {
                focusedId.current = id;
              }}
              onBlurRow={() => {
                if (focusedId.current === id) focusedId.current = null;
              }}
            />
          ),
      )}
    </>
  );
}

function PanelRecoveryRow({
  id,
  title,
  version,
  selected,
  onFocusRow,
  onBlurRow,
}: PanelRecoveryState &
  Pick<PersonalExtensionView, "id" | "title"> & {
    onFocusRow: () => void;
    onBlurRow: () => void;
  }) {
  const [busy, setBusy] = useState(false);
  const stateKey = `${version}:${selected}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const failed = failedKey === stateKey;
  const choose = async () => {
    if (busy) return;
    onFocusRow();
    setBusy(true);
    setFailedKey(null);
    try {
      const ok = await window.infinitary.plugins.personal.recover(id, version, !selected);
      if (!ok) setFailedKey(stateKey);
    } catch {
      setFailedKey(stateKey);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label={title}
      data-recovery={id}
      style={{ marginBottom: ROW_GAP }}
      onFocus={onFocusRow}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onBlurRow();
      }}
    >
      <SettingRow
        id={`recover-${id}`}
        title={title}
        description={selected ? m.settingsPanelsRecovered() : m.settingsPanelsRecovery()}
        error={failed ? m.settingsSaveFailed() : null}
        control={
          <Button size="sm" variant="secondary" off={busy} onClick={() => void choose()}>
            {selected ? m.settingsPanelsUndo() : m.settingsPanelsRecover()}
          </Button>
        }
      />
    </section>
  );
}
