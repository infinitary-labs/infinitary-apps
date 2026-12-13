import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useState } from "react";

export default function Panel({ settings, cards }: PanelProps) {
  const [answer, setAnswer] = useState("idle");
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data === "wrong-action") {
        void settings?.change("theme", { theme: "dark" }).then((result) => {
          setAnswer(result.ok ? "changed" : "refused");
        });
      }
      if (event.data === "wrong-card") {
        void cards.emit({ id: event.data, view: "proof", title: event.data, data: {} });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [settings, cards]);
  return (
    <div>
      <button
        type="button"
        data-gate-a=""
        onClick={() =>
          void cards.emit({ id: "base-card", view: "proof", title: "Base card", data: {} })
        }
      >
        Frame A
      </button>
      <p data-gate-answer="">{answer}</p>
    </div>
  );
}
