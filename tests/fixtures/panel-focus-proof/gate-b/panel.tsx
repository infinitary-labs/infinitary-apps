import type { PanelProps } from "@infinitary/contracts";
import { useState } from "react";

export default function Panel({ settings }: PanelProps) {
  const [answer, setAnswer] = useState("idle");
  return (
    <div>
      <button
        type="button"
        data-gate-b=""
        onClick={() =>
          void settings
            ?.change("theme", { theme: "light" })
            .then((result) => setAnswer(result.ok ? "changed" : "refused"))
        }
      >
        Frame B
      </button>
      <p data-gate-b-answer="">{answer}</p>
    </div>
  );
}
