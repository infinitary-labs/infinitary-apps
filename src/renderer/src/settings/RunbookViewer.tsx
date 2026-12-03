import * as m from "@shared/i18n/messages.generated";
import type { RunbookFiles } from "@shared/runbooks";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../design/core/Button";
import { runbookBlocks, runbookRuns } from "./runbookText";
import { ROW_GAP, SETTINGS_QUIET_TEXT } from "./settingRows";

const MONO = { fontFamily: "var(--font-mono)", fontSize: "var(--text-sm)" } as const;

function HeadingTag({
  level,
  style,
  children,
}: {
  level: number;
  style: CSSProperties;
  children: ReactNode;
}) {
  const Tag = level === 1 ? "h3" : level === 2 ? "h4" : "h5";
  return <Tag style={style}>{children}</Tag>;
}

function Runs({ text }: { text: string }) {
  return runbookRuns(text).map((run, i) =>
    run.style === "code" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: runs are a fixed reading of one line
      <code key={i} style={{ ...MONO, background: "var(--bg-2)", padding: "0 var(--space-1)" }}>
        {run.text}
      </code>
    ) : run.style === "bold" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: runs are a fixed reading of one line
      <strong key={i}>{run.text}</strong>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: runs are a fixed reading of one line
      <span key={i}>{run.text}</span>
    ),
  );
}

function Markdown({ text }: { text: string }) {
  const blocks = runbookBlocks(text);
  return (
    <div data-runbook-markdown="" style={{ display: "grid", gap: ROW_GAP, lineHeight: 1.5 }}>
      {blocks.map((block, i): ReactNode => {
        // A block's place is its identity: the text never reorders.
        const key = `${i}`;
        if (block.kind === "heading")
          return (
            <HeadingTag
              key={key}
              level={block.level}
              style={{
                margin: 0,
                fontWeight: 600,
                color: "var(--fg-1)",
                fontSize: block.level === 1 ? "var(--text-lg, 1.2em)" : "var(--text-md, 1em)",
              }}
            >
              <Runs text={block.text} />
            </HeadingTag>
          );
        if (block.kind === "code")
          return (
            <pre
              key={key}
              style={{
                ...MONO,
                margin: 0,
                padding: "var(--space-3)",
                background: "var(--bg-2)",
                borderRadius: "var(--radius-s)",
                overflowX: "auto",
                whiteSpace: "pre",
              }}
            >
              {block.text}
            </pre>
          );
        if (block.kind === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List key={key} style={{ margin: 0, paddingInlineStart: "var(--space-5)" }}>
              {block.items.map((item, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: an item's place is its identity
                <li key={j}>
                  <Runs text={item} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={key} style={{ margin: 0 }}>
            <Runs text={block.text} />
          </p>
        );
      })}
    </div>
  );
}

/**
 * One runbook's files, read-only, in the Runbooks tab (docs/runbooks.md, "Viewing a
 * runbook"): Markdown drawn as text, every other file as it is written, and a picker when
 * the runbook holds several files. Showing a folder is a secondary action, offered only
 * where this computer can open one.
 */
export function RunbookViewer({
  id,
  onBack,
  onShowInFolder,
}: {
  id: string;
  onBack: () => void;
  /** Absent where this computer cannot open the runbook's folder. */
  onShowInFolder?: () => void;
}) {
  const [book, setBook] = useState<RunbookFiles | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let current = true;
    setBook(null);
    setFailed(false);
    window.infinitary.settings
      .readRunbook(id)
      .then((read) => {
        if (!current) return;
        setBook(read);
        setChosen(
          read.files.find((file) => file.text !== null)?.path ?? read.files[0]?.path ?? null,
        );
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [id]);
  useEffect(() => {
    back.current?.focus();
  }, []);
  const file = book?.files.find((candidate) => candidate.path === chosen);
  return (
    <section
      data-runbook-viewer=""
      aria-label={book?.name ?? m.settingsRunbooksReading()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onBack();
        }
      }}
      style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: ROW_GAP }}>
        <Button ref={back} size="sm" variant="secondary" onClick={onBack}>
          {m.settingsRunbooksBack()}
        </Button>
        {onShowInFolder && (
          <Button size="sm" variant="secondary" onClick={onShowInFolder}>
            {m.settingsRunbooksShowInFolder()}
          </Button>
        )}
      </div>
      {failed ? (
        <p role="alert" style={{ margin: 0, color: "var(--fg-2)" }}>
          {m.settingsRunbooksReadFailed()}
        </p>
      ) : !book ? (
        <p style={{ margin: 0, color: SETTINGS_QUIET_TEXT }}>{m.settingsRunbooksReading()}</p>
      ) : (
        <>
          <div style={{ fontWeight: 600, color: "var(--fg-1)" }}>{book.name}</div>
          {book.files.length > 1 && (
            <nav
              aria-label={m.settingsRunbooksFiles()}
              style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}
            >
              {book.files.map((candidate) => (
                <Button
                  key={candidate.path}
                  size="sm"
                  variant={candidate.path === chosen ? "primary" : "secondary"}
                  aria-pressed={candidate.path === chosen}
                  onClick={() => setChosen(candidate.path)}
                >
                  {candidate.path}
                </Button>
              ))}
            </nav>
          )}
          <div
            data-runbook-file={file?.path}
            style={{
              background: "var(--bg-1)",
              borderRadius: "var(--radius-m)",
              padding: "var(--space-4)",
              color: "var(--fg-1)",
              overflowWrap: "anywhere",
            }}
          >
            {!file ? null : file.text === null ? (
              <p style={{ margin: 0, color: SETTINGS_QUIET_TEXT }}>
                {m.settingsRunbooksFileNotShown()}
              </p>
            ) : file.path.toLowerCase().endsWith(".md") ? (
              <Markdown text={file.text} />
            ) : (
              <pre style={{ ...MONO, margin: 0, whiteSpace: "pre-wrap" }}>{file.text}</pre>
            )}
          </div>
        </>
      )}
    </section>
  );
}
