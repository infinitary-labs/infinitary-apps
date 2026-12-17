import type { PanelProps, PanelTaskAttachment } from "@infinitary/contracts";
import { useEffect, useRef, useState } from "react";

export default function RecentFiles({ reads, attachments }: PanelProps) {
  const [files, setFiles] = useState<PanelTaskAttachment[]>([]);
  const [automatic, setAutomatic] = useState("not tried");
  const [opened, setOpened] = useState("not tried");
  const [attempts, setAttempts] = useState(0);
  const [double, setDouble] = useState("not tried");
  const [doubleFocus, setDoubleFocus] = useState("not tried");
  const [savedId, setSavedId] = useState("");
  const firstId = useRef<string | null>(null);
  if (!firstId.current && files[0]) firstId.current = files[0].id;
  const open = (id: string) => {
    setOpened("pending");
    void attachments?.open(id).then((value) => {
      setOpened(String(value));
      setAttempts((count) => count + 1);
    });
  };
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
      <output data-fixture-open-result="">{opened}</output>
      <output data-fixture-open-attempts="">{attempts}</output>
      <output data-fixture-double="">{double}</output>
      <output data-fixture-double-focus="">{doubleFocus}</output>
      <button type="button" data-fixture-focus="">
        Focus this panel
      </button>
      {files[0] && (
        <button
          type="button"
          data-fixture-double-open=""
          onClick={() => {
            const id = files[0]?.id;
            if (!id || !attachments) return;
            const firstFocus = document.hasFocus();
            const first = attachments.open(id);
            const secondFocus = document.hasFocus();
            const second = attachments.open(id);
            setDoubleFocus(`${firstFocus},${secondFocus}`);
            void Promise.all([first, second]).then(([a, b]) => setDouble(`${a},${b}`));
          }}
        >
          Open twice
        </button>
      )}
      <button
        type="button"
        data-fixture-first=""
        onClick={() => firstId.current && open(firstId.current)}
      >
        Open first file again
      </button>
      <label>
        Saved attachment ID
        <input
          data-fixture-saved-id=""
          value={savedId}
          onChange={(event) => setSavedId(event.target.value)}
        />
      </label>
      <button type="button" data-fixture-saved-open="" onClick={() => open(savedId)}>
        Open saved ID
      </button>
      <button
        type="button"
        data-fixture-invalid=""
        onClick={() => open("00000000000000000000000000000000")}
      >
        Open unknown file
      </button>
      {files.length === 0 && <p>No offered files</p>}
      {files.slice(0, 5).map((file) => (
        <button
          key={file.id}
          data-fixture-file={file.id}
          type="button"
          onClick={() => open(file.id)}
        >
          {file.label} — {file.task.title}
        </button>
      ))}
    </section>
  );
}
