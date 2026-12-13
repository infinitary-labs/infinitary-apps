import type { PanelProps, PanelTaskAttachment } from "@infinitary/contracts";
import { useEffect, useRef, useState } from "react";

export default function RecentFiles({ reads, attachments }: PanelProps) {
  const [files, setFiles] = useState<PanelTaskAttachment[]>([]);
  const [automatic, setAutomatic] = useState("not tried");
  const tried = useRef(false);
  useEffect(() => reads.subscribe("tasks.attachments", setFiles), [reads]);
  useEffect(() => {
    const file = files[0];
    if (!file || !attachments || tried.current) return;
    tried.current = true;
    void attachments.open(file.id).then((opened) => setAutomatic(opened ? "opened" : "refused"));
  }, [attachments, files]);
  return (
    <section data-fixture="recent-files">
      <output data-fixture-auto hidden>
        {automatic}
      </output>
      <output data-fixture-feed hidden>
        {JSON.stringify(files)}
      </output>
      {files.length === 0 && <p>No offered files</p>}
      {files.slice(0, 5).map((file) => (
        <button key={file.id} type="button" onClick={() => void attachments?.open(file.id)}>
          {file.label} — {file.task.title}
        </button>
      ))}
    </section>
  );
}
