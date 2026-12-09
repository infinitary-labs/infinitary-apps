import * as m from "@shared/i18n/messages.generated";
import { useEffect, useRef, useState } from "react";
import { Button } from "../design";
import { mainMessageRefusal } from "./composer";
import { useShellStore } from "./store";
import { TOP_BAR_HEIGHT } from "./TopBar";

/**
 * The plain Ask a question screen (docs/ask.md): one field, one button, the
 * answer under them. It sends the question as a message to the first mate and
 * shows the reply line the core keeps for it (`lastTurn`), so it adds no
 * conversation of its own, no history and no second place for cards.
 */
export function AskScreen() {
  const lastTurn = useShellStore((s) => s.lastTurn);
  const held = useShellStore(mainMessageRefusal);
  const lastTurnSeq = useShellStore((s) => s.lastTurnSeq);
  const [text, setText] = useState("");
  // The question this screen sent, so an older reply is never shown as its answer.
  const [asked, setAsked] = useState<string | null>(null);
  // The round count when it was sent: a reply counts only once a newer round began.
  const [sentSeq, setSentSeq] = useState(0);
  const [notSent, setNotSent] = useState(false);
  // Opening the screen is asking: the cursor is already in the field.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);

  const reply =
    asked !== null && lastTurnSeq > sentSeq && lastTurn?.you === asked ? lastTurn.reply : null;
  const waiting = asked !== null && !notSent && reply === null;
  const send = () => {
    const question = text.trim();
    if (!question || waiting || held) return;
    setAsked(question);
    setSentSeq(useShellStore.getState().lastTurnSeq);
    setNotSent(false);
    setText("");
    window.infinitary.conversation.send(question).catch(() => setNotSent(true));
  };

  return (
    <div
      data-ask-screen=""
      style={{
        position: "absolute",
        inset: 0,
        paddingTop: TOP_BAR_HEIGHT,
        overflowY: "auto",
        display: "flex",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          width: 640,
          maxWidth: "100%",
          boxSizing: "border-box",
          padding: "24px 20px 48px",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <p style={{ margin: 0, color: "var(--fg-2)", fontSize: "var(--text-base)" }}>
          {m.shellAskHint()}
        </p>
        <textarea
          ref={field}
          data-ask-field=""
          aria-label={m.shellAskField()}
          value={text}
          rows={4}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              send();
            }
          }}
          style={{
            width: "100%",
            boxSizing: "border-box",
            resize: "vertical",
            padding: 12,
            fontFamily: "var(--font-ui)",
            fontSize: "var(--text-base)",
            color: "var(--fg-1)",
            background: "var(--bg-1)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-m)",
          }}
        />
        <div>
          <Button
            data-ask-send=""
            variant="primary"
            disabled={!text.trim() || waiting || held !== null}
            onClick={send}
          >
            {m.shellAskSend()}
          </Button>
        </div>
        <div data-ask-answer="" aria-live="polite" style={{ color: "var(--fg-1)" }}>
          {asked !== null && (
            <p style={{ margin: "0 0 8px", color: "var(--fg-2)" }} data-ask-asked="">
              {asked}
            </p>
          )}
          {held && <p style={{ margin: 0 }}>{held}</p>}
          {waiting && <p style={{ margin: 0 }}>{m.shellAskWaiting()}</p>}
          {notSent && <p style={{ margin: 0 }}>{m.shellAskNotSent()}</p>}
          {reply && (
            <p
              data-ask-reply=""
              data-problem={reply.problem ? "" : undefined}
              style={{ margin: 0, whiteSpace: "pre-wrap" }}
            >
              {reply.words ?? reply.text}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
