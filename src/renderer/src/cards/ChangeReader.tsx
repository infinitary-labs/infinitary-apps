import { fileSizeWords } from "@shared/attachments";
import type { ChangedFile, ChangeFiles, ChangeHunk } from "@shared/changeLines";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { watchPrivateIn } from "../app/privateOnScreen";
import { Button } from "../design/core/Button";
import { fixedKeys } from "../design/core/fixedKeys";
import { IconButton } from "../design/core/IconButton";
import "./changeReader.css";
import { DIFF_SETTINGS, drawDiffPage } from "../design/cards/diffLook";
import {
  HEADING_STYLE,
  META_STYLE,
  NO_DRAG,
  tabRing,
  useViewerFade,
  useViewerKeys,
  VIEWER_ICON,
  ViewerShell,
} from "../design/cards/ViewerShell";

/**
 * A card's change, read over the whole window (docs/card-authoring.md,
 * "Reading a change's lines"; the design skill's
 * `components/cards/PictureViewer.prompt.md`, "A change's lines"): its files,
 * then one file's added and deleted lines. It only reads.
 */

type Ready = Extract<ChangeFiles, { state: "ready" }>;
type Reading = { state: "reading" } | { state: "failed" } | ChangeFiles;

export type ChangeReaderProps = {
  /** The card's title. */
  title: string;
  cardId: string;
  /** Changes whenever the card does, which may mean it offers a newer version. */
  moved: string | undefined;
  onClose: () => void;
};

export function ChangeReader({ title, cardId, moved, onClose }: ChangeReaderProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const { shown, leaving, open: fadeIn, close } = useViewerFade(dialogRef, onClose);
  const [reading, setReading] = useState<Reading>({ state: "reading" });
  /** The place in the list of the file being read, or null on the list itself. */
  const [at, setAt] = useState<number | null>(null);
  /** The file the list gives its place to, kept while one is read. */
  const [stood, setStood] = useState(0);
  const [generatedOpen, setGeneratedOpen] = useState(false);
  const asked = useRef(0);

  const read = useCallback(
    (version: string | null) => {
      asked.current += 1;
      const mine = asked.current;
      setReading({ state: "reading" });
      setAt(null);
      setStood(0);
      window.infinitary.cards.changeFiles(cardId, version).then(
        (files) => mine === asked.current && setReading(files),
        () => mine === asked.current && setReading({ state: "failed" }),
      );
    },
    [cardId],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: in once, on opening
  useEffect(() => {
    dialogRef.current?.focus();
    fadeIn();
    read(null);
  }, []);

  const ready = reading.state === "ready" ? reading : undefined;
  // The reader stays on the version it opened; a card that moves on is asked only whether it has a newer one.
  const version = ready?.version;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is the card's change, which asks again
  useEffect(() => {
    if (!version) return;
    const mine = asked.current;
    window.infinitary.cards.changeFiles(cardId, version).then(
      (files) => {
        if (mine === asked.current && files.state === "ready") setReading(files);
      },
      () => {},
    );
  }, [moved]);

  const files = ready?.files ?? NONE;
  const file = at === null ? undefined : files[at];
  const go = (to: number | null) => {
    if (to !== null && !files[to]) return;
    if (to !== null) setStood(to);
    if (to !== null && files[to]?.generated) setGeneratedOpen(true);
    setAt(to);
  };

  useViewerKeys(leaving, (event) => {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (event.key === "Escape") close();
    else if (plain && at !== null && event.key === "ArrowLeft") go(at - 1);
    else if (plain && at !== null && event.key === "ArrowRight") go(at + 1);
    else if (event.key !== "Tab" || !tabRing(event, dialogRef.current)) return;
    event.preventDefault();
    event.stopPropagation();
  });

  const totals = useMemo(
    () =>
      files.reduce(
        (sum, each) => ({ added: sum.added + each.added, deleted: sum.deleted + each.deleted }),
        { added: 0, deleted: 0 },
      ),
    [files],
  );

  return (
    <ViewerShell
      dialogRef={dialogRef}
      label={m.uiChangeReaderFrom({ title })}
      marker="data-change-reader"
      shown={shown}
      leaving={leaving}
      heading={
        file ? (
          <span style={HEADING_STYLE} title={file.path} data-change-name="">
            <FilePath path={file.path} />
          </span>
        ) : (
          <span style={HEADING_STYLE} data-change-name="">
            {title}
          </span>
        )
      }
      meta={
        ready && (
          <span style={META_STYLE} data-change-size="">
            {!file && m.uiChangeReaderFiles({ count: files.length })}
            {(!file || hasLines(file)) && <Counts {...(file ?? totals)} />}
          </span>
        )
      }
      tools={
        file &&
        at !== null && (
          <>
            <Button variant="ghost" size="sm" onClick={() => go(null)} style={NO_DRAG}>
              {m.uiChangeReaderAllFiles()}
            </Button>
            <IconButton
              label={m.uiChangeReaderPrevious()}
              {...fixedKeys("ArrowLeft")}
              disabled={at === 0}
              onClick={() => go(at - 1)}
              style={NO_DRAG}
            >
              <Chevron to="before" />
            </IconButton>
            <IconButton
              label={m.uiChangeReaderNext()}
              {...fixedKeys("ArrowRight")}
              disabled={at === files.length - 1}
              onClick={() => go(at + 1)}
              style={NO_DRAG}
            >
              <Chevron to="after" />
            </IconButton>
          </>
        )
      }
      closeLabel={m.uiChangeReaderClose()}
      close={close}
    >
      {/* The backdrop's click is the pointer's twin of Esc, which the window
          listener above already gives the keyboard. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the backdrop, see above */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc is its key */}
      <div
        className="change-row"
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        {ready?.newer && (
          <p className="change-newer" role="status" data-change-newer="">
            {m.uiChangeReaderNewer()}
            <Button size="sm" variant="secondary" onClick={() => read(ready.newer ?? null)}>
              {m.uiChangeReaderReadNewer()}
            </Button>
          </p>
        )}
        {reading.state !== "ready" ? (
          <Standing
            words={standingWords(reading)}
            onAgain={reading.state === "reading" ? undefined : () => read(null)}
          />
        ) : files.length === 0 ? (
          <Standing words={m.uiChangeReaderNone()} />
        ) : file && at !== null ? (
          <FileLines
            key={`${reading.version}-${at}`}
            cardId={cardId}
            version={reading.version}
            index={at}
            file={file}
          />
        ) : (
          <FileList
            files={files}
            stood={stood}
            onStand={setStood}
            generatedOpen={generatedOpen}
            onGenerated={setGeneratedOpen}
            onOpen={go}
          />
        )}
      </div>
    </ViewerShell>
  );
}

const NONE: Ready["files"] = [];

function standingWords(reading: Exclude<Reading, Ready>): string {
  if (reading.state === "reading") return m.uiChangeReaderReading();
  return reading.state === "unavailable" && reading.computer
    ? m.uiChangeReaderOutOfReach({ computer: reading.computer })
    : m.uiChangeReaderUnreadable();
}

/** The words that stand where the files or lines would, with Try again where asking again may help. */
function Standing({ words, onAgain }: { words: string; onAgain?: (() => void) | undefined }) {
  return (
    <div className="change-standing" role="status" data-change-state="">
      <p>{words}</p>
      {onAgain && (
        <Button size="sm" variant="secondary" onClick={onAgain}>
          {m.uiChangeReaderTryAgain()}
        </Button>
      )}
    </div>
  );
}

const Chevron = ({ to }: { to: "before" | "after" }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" {...VIEWER_ICON} aria-hidden="true">
    <path className="change-chevron" d={to === "before" ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
  </svg>
);

/** A path as code, its folder quiet so the name reads first. Left to right in every language. */
function FilePath({ path }: { path: string }) {
  const name = path.lastIndexOf("/") + 1;
  return (
    <bdi dir="ltr" className="change-path">
      <span className="change-folder">{path.slice(0, name)}</span>
      <span className="change-name">{path.slice(name)}</span>
    </bdi>
  );
}

const hasLines = (file: ChangedFile) => file.added > 0 || file.deleted > 0;

function Counts({ added, deleted }: { added: number; deleted: number }) {
  const words = { added: formatNumber(added), deleted: formatNumber(deleted) };
  return (
    <span className="change-counts">
      <span className="change-unseen">{m.settleLinesRest(words)}</span>
      <span aria-hidden="true" dir="ltr" className="change-numbers">
        <span className="change-added">{`+${words.added}`}</span>
        <span className="change-deleted">{`−${words.deleted}`}</span>
      </span>
    </span>
  );
}

const KINDS: Record<
  ChangedFile["kind"],
  { added: () => string; deleted: () => string; changed: (() => string) | undefined }
> = {
  text: {
    added: m.uiChangeReaderKindText,
    deleted: m.uiChangeReaderKindTextDeleted,
    changed: undefined,
  },
  picture: {
    added: m.uiChangeReaderKindPicture,
    deleted: m.uiChangeReaderKindPictureDeleted,
    changed: m.uiChangeReaderKindPictureChanged,
  },
  binary: {
    added: m.uiChangeReaderKindBinary,
    deleted: m.uiChangeReaderKindBinaryDeleted,
    changed: m.uiChangeReaderKindBinaryChanged,
  },
  link: {
    added: m.uiChangeReaderKindLink,
    deleted: m.uiChangeReaderKindLinkDeleted,
    changed: m.uiChangeReaderKindLinkChanged,
  },
  submodule: {
    added: m.uiChangeReaderKindSubmodule,
    deleted: m.uiChangeReaderKindSubmoduleDeleted,
    changed: m.uiChangeReaderKindSubmoduleChanged,
  },
};

const sizeWords = (before: string | undefined, after: string | undefined): string[] => {
  if (before && after && before !== after) return [m.uiChangeReaderSizes({ before, after })];
  const only = after ?? before;
  return only ? [only] : [];
};

/** What the change did to the file besides its lines, each in a few words. */
function changeWords(file: ChangedFile): string[] {
  const { kind, change } = file;
  const [before, after] = [file.sizeBefore, file.sizeAfter].map((size) =>
    size === undefined ? undefined : fileSizeWords(size),
  );
  const untouched = change === "renamed" && !hasLines(file) && before === after;
  const did =
    change === "added" || change === "deleted"
      ? KINDS[kind][change]()
      : untouched
        ? undefined
        : KINDS[kind].changed?.();
  return [
    ...(file.from === undefined ? [] : [m.uiChangeReaderRenamed({ path: file.from })]),
    ...(did === undefined ? [] : [did]),
    ...(file.runs === undefined
      ? []
      : [file.runs ? m.uiChangeReaderRuns() : m.uiChangeReaderRunsNoMore()]),
    ...(kind === "text" ? [] : sizeWords(before, after)),
  ];
}

function FileWords({ file }: { file: ChangedFile }) {
  const words = changeWords(file);
  return words.length === 0 ? null : (
    <span className="change-words">
      {words.map((each) => (
        <span key={each}>{each}</span>
      ))}
    </span>
  );
}

/** Every file of the change, the generated ones in one closed group at its end. */
function FileList({
  files,
  stood,
  onStand,
  generatedOpen,
  onGenerated,
  onOpen,
}: {
  files: Ready["files"];
  stood: number;
  onStand: (index: number) => void;
  generatedOpen: boolean;
  onGenerated: (open: boolean) => void;
  onOpen: (index: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const firstGenerated = files.findIndex((file) => file.generated);
  const written = firstGenerated < 0 ? files.length : firstGenerated;
  const generated = files.slice(written);
  // The group's own row stands at the generated files' first place while it is closed.
  const standing = !generatedOpen && stood >= written ? GROUP : stood;

  // The list takes the focus as it opens and gives it back to the file just read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves in once, as the list opens
  useLayoutEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-change-at="${standing}"]`)
      ?.focus({ preventScroll: standing === 0 });
  }, []);

  const step = (event: React.KeyboardEvent) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-change-at]") ?? [])];
    const now = rows.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === "ArrowDown"
        ? now + 1
        : event.key === "ArrowUp"
          ? now - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : undefined;
    const row = to === undefined ? undefined : rows[to];
    if (!row) return;
    event.preventDefault();
    row.focus();
  };
  const row = (file: ChangedFile, index: number) => (
    <li key={`${index} ${file.path}`}>
      <button
        type="button"
        className="change-file"
        data-change-at={index}
        tabIndex={standing === index ? 0 : -1}
        onFocus={() => onStand(index)}
        onClick={() => onOpen(index)}
      >
        <FilePath path={file.path} />
        <FileWords file={file} />
        {hasLines(file) && <Counts {...file} />}
      </button>
    </li>
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrows move between the buttons inside
    <div ref={listRef} className="change-sheet change-list" onKeyDown={step}>
      <ul data-change-files="">{files.slice(0, written).map(row)}</ul>
      {generated.length > 0 && (
        <>
          <button
            type="button"
            className="change-file change-group"
            aria-expanded={generatedOpen}
            data-change-at={GROUP}
            tabIndex={standing === GROUP ? 0 : -1}
            onFocus={() => onStand(written)}
            onClick={() => onGenerated(!generatedOpen)}
          >
            <svg
              className="change-twist"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              {...VIEWER_ICON}
              aria-hidden="true"
            >
              <path d="m9 6 6 6-6 6" />
            </svg>
            {m.uiChangeReaderGenerated({ count: generated.length })}
            <Counts
              added={generated.reduce((sum, file) => sum + file.added, 0)}
              deleted={generated.reduce((sum, file) => sum + file.deleted, 0)}
            />
          </button>
          {generatedOpen && (
            <ul data-change-generated="">
              {generated.map((file, place) => row(file, written + place))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

const GROUP = -1;

type Lines =
  | { state: "reading" }
  | { state: "failed" }
  | { state: "large" }
  | { state: "unavailable"; computer?: string | undefined }
  | { state: "ready"; pages: ChangeHunk[][]; next: number | null; more: "idle" | "reading" };

/** One file's lines, a page at a time. */
function FileLines({
  cardId,
  version,
  index,
  file,
}: {
  cardId: string;
  version: string;
  index: number;
  file: ChangedFile;
}) {
  const regionRef = useRef<HTMLElement>(null);
  const here = useRef(true);
  const [lines, setLines] = useState<Lines>(
    hasLines(file) ? { state: "reading" } : { state: "ready", pages: [], next: null, more: "idle" },
  );

  const read = (from: number, before: ChangeHunk[][]) => {
    setLines(
      before.length > 0
        ? { state: "ready", pages: before, next: from, more: "reading" }
        : { state: "reading" },
    );
    window.infinitary.cards.changeLines(cardId, version, index, from).then(
      (answer) => {
        if (!here.current) return;
        if (answer.state !== "ready") setLines(answer);
        else
          setLines({
            state: "ready",
            pages: [...before, answer.hunks],
            next: answer.next,
            more: "idle",
          });
      },
      () => here.current && setLines({ state: "failed" }),
    );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: a file is one reading, keyed by its place
  useEffect(() => {
    here.current = true;
    // Previous and Next keep the focus while they can be pressed again.
    const active = document.activeElement;
    if (!(active instanceof HTMLButtonElement) || active.disabled)
      regionRef.current?.focus({ preventScroll: true });
    if (hasLines(file)) read(0, []);
    return () => {
      here.current = false;
    };
  }, []);

  const words =
    lines.state === "ready"
      ? undefined
      : lines.state === "large"
        ? m.uiChangeReaderTooLarge()
        : standingWords(lines);
  const pages = lines.state === "ready" ? lines.pages : [];
  return (
    <section
      ref={regionRef}
      className="change-sheet change-lines"
      aria-label={file.path}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region the keyboard reads
      tabIndex={0}
      data-change-lines=""
    >
      <FileWords file={file} />
      {words !== undefined ? (
        <Standing
          words={words}
          onAgain={
            lines.state === "reading" || lines.state === "large" ? undefined : () => read(0, [])
          }
        />
      ) : pages.every((page) => page.length === 0) ? (
        <p className="change-none">{m.uiChangeReaderNoLines()}</p>
      ) : (
        pages.map((page, place) => (
          <LinesPage
            // Pages only ever join at the end.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={place}
            path={file.path}
            hunks={page}
            digits={String(lastNumber(pages)).length}
            apart={place > 0 && !goesOn(pages[place - 1], page)}
          />
        ))
      )}
      {lines.state === "ready" && lines.next !== null && (
        <Button
          size="sm"
          variant="secondary"
          pending={lines.more === "reading"}
          style={{ margin: "var(--space-3)" }}
          onClick={() => {
            const { next } = lines;
            if (next === null) return;
            regionRef.current?.focus({ preventScroll: true });
            read(next, lines.pages);
          }}
        >
          {m.uiChangeReaderShowMore()}
        </Button>
      )}
    </section>
  );
}

/** Where a hunk's lines end, in the file before the change and after it. */
function endOf(hunk: ChangeHunk): { before: number; after: number } {
  const count = (kind: "added" | "deleted") =>
    hunk.lines.filter((line) => line.kind !== kind).length;
  return { before: hunk.before + count("added"), after: hunk.after + count("deleted") };
}

/** Whether `page` starts at the very line after `last`, with none left out between. */
function goesOn(last: ChangeHunk[] | undefined, page: ChangeHunk[]): boolean {
  const end = last?.at(-1);
  const start = page[0];
  if (!end || !start) return true;
  const { before, after } = endOf(end);
  return before === start.before && after === start.after;
}

/** The largest line number shown, so every page's numbers take one width. */
function lastNumber(pages: readonly ChangeHunk[][]): number {
  const last = pages.at(-1)?.at(-1);
  if (!last) return 0;
  const { before, after } = endOf(last);
  return Math.max(before, after);
}

/** One page of lines, drawn by Diffs in this app's look (./diffLook). */
function LinesPage({
  path,
  hunks,
  digits,
  apart,
}: {
  path: string;
  hunks: ChangeHunk[];
  digits: number;
  apart: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const into = ref.current;
    return into ? drawDiffPage(into, path, hunks, watchPrivateIn) : undefined;
  }, [path, hunks]);
  return (
    <div
      ref={ref}
      dir="ltr"
      className="change-page"
      {...(apart ? { "data-apart": "" } : {})}
      style={
        {
          ...DIFF_SETTINGS,
          "--diffs-min-number-column-width": `${digits}ch`,
        } as React.CSSProperties
      }
    />
  );
}
