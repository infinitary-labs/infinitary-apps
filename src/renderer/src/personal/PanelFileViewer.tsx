import type { AttachmentViewAnswer, FileView } from "@shared/fileViewer";
import { useState, useSyncExternalStore } from "react";
import { cardFileNotSavedWords, cardFileSavedWords } from "../cards/cardFileWords";
import { FileViewer } from "../cards/FileViewer";
import { giveFocusBack } from "../plugins/frames/frameFocus";

/**
 * Kept files and task attachments open in the app's viewer on a panel press.
 * The panel frame never receives file bytes. The window shows one file at a
 * time, and closing it returns focus to the frame that asked.
 */
type Showing = {
  fileId: string;
  view: FileView | Extract<AttachmentViewAnswer, { saveOnly: true }>;
  frame: HTMLIFrameElement | null;
  seq: number;
} & ({ source: "panel"; panel: string } | { source: "attachment" });

let showing: Showing | null = null;
let shown = 0;
const listeners = new Set<() => void>();

function set(next: Showing | null): void {
  showing = next;
  for (const listener of listeners) listener();
}

/**
 * Opens `fileId` of `panel`'s kept files in the viewer, in place of any shown
 * now; false, with nothing shown, when the panel does not keep it.
 */
export async function showPanelFile(
  panel: string,
  fileId: string,
  frame: HTMLIFrameElement | null,
): Promise<boolean> {
  const view = await window.infinitary.plugins.viewKeptFile(panel, fileId);
  if ("refused" in view) return false;
  shown += 1;
  set({ source: "panel", panel, fileId, view, frame, seq: shown });
  return true;
}

export async function showTaskAttachment(
  fileId: string,
  frame: HTMLIFrameElement | null,
): Promise<boolean> {
  const view = await window.infinitary.tasks.viewAttachment(fileId);
  if ("refused" in view) return false;
  shown += 1;
  set({ source: "attachment", fileId, view, frame, seq: shown });
  return true;
}

/**
 * Closes the shown file, if any. A window whose control goes off shows none
 * of the first mate's files (docs/view.md, "A computer that cannot control").
 */
export function closePanelFile(): void {
  if (showing) set(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function PanelFileViewer() {
  const current = useSyncExternalStore(subscribe, () => showing);
  if (!current) return null;
  return <ShownFile key={current.seq} showing={current} />;
}

function ShownFile({ showing: current }: { showing: Showing }) {
  const [saving, setSaving] = useState(false);
  const [saveLine, setSaveLine] = useState<string | undefined>(undefined);
  const { fileId, view, frame } = current;
  const { name } = view;
  return (
    <FileViewer
      name={name}
      saveOnlyBytes={"saveOnly" in view ? view.bytes : undefined}
      open={() => Promise.resolve("saveOnly" in view ? { refused: view.reason } : view)}
      saving={saving}
      saveLine={saveLine}
      onSave={() => {
        if (saving) return;
        setSaving(true);
        const save =
          current.source === "attachment"
            ? window.infinitary.tasks.saveAttachment(fileId)
            : window.infinitary.plugins.saveKeptFile(current.panel, fileId);
        save
          .then(
            (saved) => setSaveLine(cardFileSavedWords(saved.savedAs)),
            () => setSaveLine(cardFileNotSavedWords(name)),
          )
          .finally(() => setSaving(false));
      }}
      onClose={() => {
        if (showing?.seq === current.seq) set(null);
        giveFocusBack(frame);
      }}
    />
  );
}
