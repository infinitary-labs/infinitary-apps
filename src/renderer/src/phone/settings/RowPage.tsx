import * as m from "@shared/i18n/messages.generated";
import { Fragment, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button, Switch } from "../../design";
import type { PhonePageView, PhoneRow } from "../../settings/phoneSettingsPage";
import { CHECK, CHEVRON } from "../icons";
import { Note, PageName, Problem } from "./parts";
import type { RowPages } from "./rowPages";

type Row<K extends PhoneRow["kind"]> = Extract<PhoneRow, { kind: K }>;
type Field = Row<"text" | "long-text" | "sealed" | "amount" | "hours">;

/** Rows that share one card with their neighbors; the rest stand alone. */
function isListed(row: PhoneRow): boolean {
  if (row.kind === "action") return row.opens === true || row.note !== undefined;
  return row.kind === "line" || row.kind === "switch" || row.kind === "link";
}

/**
 * A page of the computer's Settings that changes things, drawn row by row as
 * the shared script answers it (docs/ios.md, "Settings pages that change").
 * Every kind in the script's closed list is drawn here, once.
 */
export function RowPage({ page, pages }: { page: PhonePageView; pages: RowPages }) {
  const blocks: PhoneRow[][] = [];
  for (const row of page.rows) {
    const last = blocks.at(-1);
    if (last?.[0] && isListed(last[0]) && isListed(row)) last.push(row);
    else blocks.push([row]);
  }
  const question = page.rows.find((row) => row.kind === "question")?.id ?? null;
  const asked = useRef(question);
  // A question takes its button's place, so the keys go with it: to No, and back to the button.
  useLayoutEffect(() => {
    const was = asked.current;
    asked.current = question;
    if (was === question) return;
    const to = question
      ? '[data-phone-answer="no"]'
      : `[data-phone-row="${CSS.escape((was ?? "").replace(/^ask:/, ""))}"]`;
    document.querySelector<HTMLElement>(`[data-phone-settings] ${to}`)?.focus();
  }, [question]);
  const at = page.problem?.row;
  const problem = (rows: PhoneRow[]) => (
    <Problem words={rows.some((row) => row.id === at) ? page.problem?.text : null} />
  );
  return (
    // A page under another starts with nothing typed on the last one.
    <Fragment key={page.id}>
      <PageName>{page.title}</PageName>
      {page.problem && at === undefined && <Problem words={page.problem.text} />}
      {blocks.map((rows) => {
        const first = rows[0] as PhoneRow;
        return (
          <section key={first.id} className="phone-group">
            {isListed(first) ? (
              <div className="phone-list">
                {rows.map((row) => (
                  <Listed key={row.id} row={row} pages={pages} />
                ))}
              </div>
            ) : (
              <Alone row={first} pages={pages} />
            )}
            {problem(rows)}
          </section>
        );
      })}
    </Fragment>
  );
}

function Words({ label, note, danger }: { label: string; note?: string; danger?: boolean }) {
  return (
    <span className="phone-row-words" data-tone={danger ? "danger" : undefined}>
      <span>{label}</span>
      {note && <small className="phone-kept-lines">{note}</small>}
    </span>
  );
}

const noted = (note: string | undefined) => (note === undefined ? {} : { note });

function Listed({ row, pages }: { row: PhoneRow; pages: RowPages }): ReactNode {
  switch (row.kind) {
    case "switch":
      return (
        <div className="phone-row" data-phone-row={row.id}>
          <Words label={row.label} {...noted(row.note)} />
          <Switch
            checked={row.on}
            aria-label={row.label}
            disabled={row.off === true}
            pending={row.busy === true}
            onChange={(on) => !row.busy && pages.press(row.id, on ? "on" : "off")}
          />
        </div>
      );
    case "action":
      return (
        <button
          type="button"
          className="phone-row"
          data-phone-row={row.id}
          // Opening a page names it, so the way back lands on its row.
          data-phone-open={row.opens ? row.id : undefined}
          disabled={row.off === true}
          aria-busy={row.busy || undefined}
          onClick={() => !row.busy && pages.press(row.id)}
        >
          <Words label={row.label} danger={row.tone === "danger"} {...noted(row.note)} />
          {row.value && <span className="phone-row-value">{row.value}</span>}
          {row.opens && <span className="phone-row-chevron">{CHEVRON}</span>}
        </button>
      );
    case "link":
      return (
        <a
          className="phone-row"
          data-phone-row={row.id}
          href={row.url}
          target="_blank"
          rel="noreferrer"
        >
          <Words label={row.label} />
        </a>
      );
    case "line":
      return (
        <div className="phone-row" data-phone-row={row.id}>
          <Words label={row.label} {...noted(row.note)} />
          {row.value && <span className="phone-row-value">{row.value}</span>}
        </div>
      );
    default:
      return null;
  }
}

function Alone({ row, pages }: { row: PhoneRow; pages: RowPages }): ReactNode {
  switch (row.kind) {
    case "note":
      return (
        <div data-phone-row={row.id}>
          <Note {...(row.tone ? { tone: row.tone } : {})}>{row.text}</Note>
        </div>
      );
    case "group":
      return (
        <div className="phone-heading">
          {row.label && <h3>{row.label}</h3>}
          {row.note && <p>{row.note}</p>}
        </div>
      );
    case "pick":
      return <Pick row={row} pages={pages} />;
    case "action":
      return (
        <div className="phone-choices">
          <Button
            variant={
              row.tone === "primary" ? "primary" : row.tone === "danger" ? "danger" : "secondary"
            }
            data-phone-row={row.id}
            disabled={row.off === true}
            pending={row.busy === true}
            onClick={() => pages.press(row.id)}
          >
            {row.label}
          </Button>
        </div>
      );
    case "question":
      return (
        <div className="phone-group" role="alert" data-phone-row="question">
          <p className="phone-ask">{row.text}</p>
          <div className="phone-choices">
            <Button
              variant={row.tone === "danger" ? "danger" : "primary"}
              data-phone-answer="yes"
              onClick={() => pages.press(row.id, "yes")}
            >
              {row.yes}
            </Button>
            <Button
              variant="secondary"
              data-phone-answer="no"
              onClick={() => pages.press(row.id, "no")}
            >
              {row.no}
            </Button>
          </div>
        </div>
      );
    case "copy":
      return (
        <div className="phone-group" data-phone-row={row.id}>
          {row.label && <span className="phone-field-label">{row.label}</span>}
          <code className="phone-copy">{row.text}</code>
          <div className="phone-choices">
            <Button
              variant="secondary"
              onClick={() => void navigator.clipboard.writeText(row.text).catch(() => {})}
            >
              {m.cardNoteCopy()}
            </Button>
          </div>
        </div>
      );
    case "progress":
      return (
        <div className="phone-group" data-phone-row={row.id}>
          <Note>{row.label}</Note>
          <progress
            aria-label={row.label}
            max={1}
            {...(row.share === undefined ? {} : { value: row.share })}
          />
        </div>
      );
    case "text":
    case "long-text":
    case "sealed":
    case "amount":
    case "hours":
      return <FieldRow row={row} pages={pages} />;
    default:
      return null;
  }
}

/** One choice as a list, since a model's name needs its whole line. */
function Pick({ row, pages }: { row: Row<"pick">; pages: RowPages }) {
  const off = row.off === true || row.busy === true;
  return (
    <>
      {row.note && <Note>{row.note}</Note>}
      <div
        role="radiogroup"
        aria-label={row.label}
        aria-busy={row.busy || undefined}
        className="phone-list"
        data-phone-row={row.id}
        data-off={row.off ? "" : undefined}
      >
        {row.options.map((option) => (
          <label key={option.id} className="phone-row phone-choice">
            <input
              type="radio"
              name={`phone-${row.id}`}
              value={option.id}
              checked={option.id === row.value}
              disabled={option.off === true}
              aria-disabled={off || undefined}
              onChange={() => !off && pages.press(row.id, option.id)}
            />
            <Words label={option.label} {...noted(option.note)} />
            {option.id === row.value && <span className="phone-check">{CHECK}</span>}
          </label>
        ))}
      </div>
    </>
  );
}

/** What a field holds until it is sent, in this row alone: gone with its page, and a sealed one's with its press. */
function FieldRow({ row, pages }: { row: Field; pages: RowPages }) {
  const [draft, setDraft] = useState<string | null>(null);
  const kept =
    row.kind === "hours" ? `${row.from}-${row.to}` : row.kind === "sealed" ? "" : row.value;
  const text = draft ?? kept;
  const live = !row.off && !row.busy;
  const ready = live && (row.kind !== "sealed" || text !== "");
  const type = (next: string) => {
    setDraft(next);
    if (row.send === undefined) pages.press(row.id, next);
  };
  const save = () => {
    if (!ready || row.send === undefined) return;
    setDraft(null);
    if (row.kind === "sealed") pages.seal(row.id, text);
    else pages.press(row.id, row.kind === "amount" ? text.replace(",", ".") : text);
  };
  const named = {
    "aria-label": row.label,
    disabled: row.off === true && row.send !== undefined,
    autoCapitalize: "none",
    autoComplete: "off",
    spellCheck: false,
  };
  return (
    <form
      className="phone-field"
      data-phone-row={row.id}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <span className="phone-field-label" aria-hidden="true">
        {row.label}
      </span>
      {row.kind === "sealed" && row.standing && <span>{row.standing}</span>}
      <div className="phone-amount">
        {row.kind === "amount" && row.before && <span aria-hidden="true">{row.before}</span>}
        {row.kind === "long-text" ? (
          <textarea
            {...named}
            rows={4}
            value={text}
            placeholder={row.placeholder}
            onChange={(event) => type(event.target.value)}
          />
        ) : row.kind === "hours" ? (
          [0, 1].map((side) => {
            const times = text.split("-");
            return (
              <input
                key={side}
                {...named}
                type="time"
                value={times[side] ?? ""}
                onChange={({ target }) =>
                  type(side === 0 ? `${target.value}-${times[1]}` : `${times[0]}-${target.value}`)
                }
              />
            );
          })
        ) : (
          <input
            {...named}
            type={row.kind === "sealed" ? "password" : "text"}
            inputMode={row.kind === "amount" ? "decimal" : undefined}
            value={text}
            placeholder={row.kind === "amount" ? undefined : row.placeholder}
            onChange={(event) => type(event.target.value)}
          />
        )}
        {row.kind === "amount" && row.after && <span aria-hidden="true">{row.after}</span>}
        {row.send !== undefined && (
          <Button type="submit" variant="secondary" disabled={!ready}>
            {row.send}
          </Button>
        )}
      </div>
      {row.note && <Note>{row.note}</Note>}
    </form>
  );
}
