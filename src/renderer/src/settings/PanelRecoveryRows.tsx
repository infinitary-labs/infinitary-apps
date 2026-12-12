import * as m from "@shared/i18n/messages.generated";
import type {
  PanelRecoveryState,
  PersonalExtensionView,
  PersonalSnapshot,
} from "@shared/personal/manifest";
import { useEffect, useState } from "react";
import { Button } from "../design";
import { ROW_GAP, SettingRow } from "./settingRows";

export function PanelRecoveryRows() {
  const [panels, setPanels] = useState<PersonalExtensionView[]>([]);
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
  return (
    <>
      {panels.map(
        ({ id, title, recovery }) =>
          recovery && <PanelRecoveryRow key={id} id={id} title={title} {...recovery} />,
      )}
    </>
  );
}

function PanelRecoveryRow({
  id,
  title,
  version,
  selected,
}: PanelRecoveryState & Pick<PersonalExtensionView, "id" | "title">) {
  const [busy, setBusy] = useState(false);
  const stateKey = `${version}:${selected}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const failed = failedKey === stateKey;
  const choose = async () => {
    if (busy) return;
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
    <section aria-label={title} data-recovery={id} style={{ marginBottom: ROW_GAP }}>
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
