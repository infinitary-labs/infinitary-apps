import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { elsewhereWords, type ProjectPill } from "@shared/projectFocus";
import { foldForSearch } from "@shared/searchText";
import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { IconButton, Input } from "../design";
import { isComposing } from "../design/core/composing";
import { useRestLabel } from "../design/core/restLabel";
import { focusWithRing } from "../design/focus";
import { motionToken } from "../design/motion";
import { selectedSearchIndex, stepSelection } from "./commandRows";
import { type CommandKeys, useCommandKeys } from "./keyHints";
import { idleMark, waitingMark, workingMark } from "./projectMarks";
import "./projectFocus.css";
import { projectFocus, useProjectFocus } from "./projectFocus";

/**
 * The top bar's project pill (docs/project-focus.md; the design skill's
 * components/core/ProjectFocus.prompt.md). At rest one pill sits centred in
 * the bar: All projects, or the focused project's name, with the Tasks
 * panel's waiting, working and idle marks and a right-pointing arrow, because the
 * projects open to the right of All projects. Pressing it opens the row,
 * centred on the bar: All projects, then one pill per project, each gliding
 * out from where the pill was so the row fans out both ways, and at its end
 * the same arrow turned back, which folds the row again. Esc, a
 * press outside the row and a pick fold it too.
 *
 * Focused, the pill wears the accent border and a × beside it (Show all
 * projects), and a quiet tail says how many tasks wait on the captain in
 * other projects, which opens the row. A row too wide for the bar's room
 * ends in a +N pill that lists the rest and searches every project by name.
 */

/** The bar's room the row may take, in the bar's own coordinates. */
export type BarRoom = { left: number; right: number; rtl: boolean };

/** Space between pills, px: the row's `gap`. */
const GAP_PX = 6;
/** The gap left clear at the room's edges, px. */
const EDGE_PX = 12;
/** Each further pill starts its glide this much later, ms, up to the last. */
const STAGGER_MS = 24;
const STAGGER_LAST_MS = 120;

type Phase = "closed" | "measuring" | "open" | "closing";

/** Where the open row sits, and where each pill glides from. */
type Placement = {
  left: number;
  maxWidth: number;
  menuInset: number;
  /** The projects drawn in the row; the rest are behind the +N pill. */
  shown: readonly string[];
  /** Each drawn item's start, px from its place: "all", project ids, "more", "fold". */
  from: Readonly<Record<string, number>>;
};

function arrow(back: boolean) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
    </svg>
  );
}

const clearIcon = (
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

type CountsOf = { waiting: number; working: number; idle: number };

function Counts({ waiting, working, idle }: CountsOf) {
  return (
    <>
      {waiting > 0 && (
        <span className="fm-pf-n" data-pf-count="waiting">
          {waitingMark}
          {waiting}
        </span>
      )}
      {working > 0 && (
        <span className="fm-pf-n" data-pf-count="working">
          {workingMark}
          {working}
        </span>
      )}
      {idle > 0 && (
        <span className="fm-pf-n" data-pf-count="idle">
          {idleMark}
          {idle}
        </span>
      )}
    </>
  );
}

/** The words a pill's rest shows: its name and its three counts. */
function wordsOf(name: string, { waiting, working, idle }: CountsOf): string {
  return m.shellProjectPillWords({
    name,
    waiting: formatNumber(waiting),
    working: formatNumber(working),
    idle: formatNumber(idle),
  });
}

type Item = CountsOf & { id: string; name: string; key?: string };

function OptionPill({
  item,
  checked,
  stop,
  keep,
  slide,
  onPick,
  setRef,
}: {
  item: Item;
  checked: boolean;
  stop: boolean;
  /** The pill a pick or a fold keeps in sight while the others fold into it. */
  keep: boolean;
  slide: React.CSSProperties;
  onPick: (id: string) => void;
  setRef: (id: string, node: HTMLButtonElement | null) => void;
}) {
  const rest = useRestLabel(wordsOf(item.name, item));
  const restRef = rest.ref;
  const ref = useCallback(
    (node: HTMLButtonElement | null) => {
      restRef(node);
      setRef(item.id, node);
    },
    [restRef, setRef, item.id],
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native radio cannot hold the pill's counts it is drawn with
    <button
      {...rest}
      ref={ref}
      type="button"
      role="radio"
      className="fm-pf-pill fm-pf-slide"
      aria-checked={checked ? "true" : "false"}
      aria-label={wordsOf(item.name, item)}
      tabIndex={stop ? 0 : -1}
      data-project-focus-option={item.key ?? "all"}
      data-pf-id={item.id}
      data-pf-quiet={
        item.id !== "all" && item.waiting + item.working + item.idle === 0 ? "" : undefined
      }
      data-pf-keep={keep ? "" : undefined}
      style={slide}
      onPointerEnter={rest.onPointerEnter}
      // The stage lights the pill once the pointer moves onto it, never on
      // enter: the row opens under the pointer that pressed the folded pill,
      // and the browser reports that pill entered with no movement, which
      // dimmed every crewmate on a still click (INF-1292).
      onPointerMove={() => projectFocus.setRest(item.id)}
      onPointerLeave={(event) => {
        rest.onPointerLeave(event);
        projectFocus.setRest(null);
      }}
      onFocus={(event) => {
        rest.onFocus(event);
        projectFocus.setRest(item.id);
      }}
      onBlur={(event) => {
        rest.onBlur(event);
        projectFocus.setRest(null);
      }}
      onClick={() => onPick(item.id)}
    >
      <bdi className="fm-pf-name">{item.name}</bdi>
      <Counts waiting={item.waiting} working={item.working} idle={item.idle} />
    </button>
  );
}

export function ProjectFocusControl({ room }: { room: () => BarRoom | null }) {
  const state = useProjectFocus();
  const { pills, focus, shown: pillShown, elsewhere } = state;
  const openKeys = useCommandKeys("project-focus.open");
  const clearKeys = useCommandKeys("project-focus.clear");
  const [phase, setPhase] = useState<Phase>("closed");
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [stop, setStop] = useState<string>("all");
  const [menu, setMenu] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const anchor = useRef(0);
  const pillRefs = useRef(new Map<string, HTMLButtonElement>());
  const moreRef = useRef<HTMLButtonElement>(null);
  /** Focus was in the row as it folded: the pill takes it back. */
  const returnFocus = useRef(false);
  /** The row was opened by a key: focus goes onto its pills. */
  const byKey = useRef(false);
  const setRef = useCallback((id: string, node: HTMLButtonElement | null) => {
    if (node) pillRefs.current.set(id, node);
    else pillRefs.current.delete(id);
  }, []);

  const projects: readonly ProjectPill[] = pills?.projects ?? [];
  const focused = projects.find((project) => project.id === focus) ?? null;
  const items: Item[] = [
    {
      id: "all",
      name: m.shellProjectAll(),
      waiting: pills?.waiting ?? 0,
      working: pills?.working ?? 0,
      idle: pills?.idle ?? 0,
    },
    ...projects.map((project) => ({ ...project })),
  ];

  // The store says open or closed (a pick, Esc, a press outside, a
  // command); the row plays its way there.
  useEffect(() => {
    if (state.open && (phase === "closed" || phase === "closing")) {
      const pill = pillRef.current;
      const bar = rootRef.current?.offsetParent;
      if (pill && bar)
        anchor.current = pill.getBoundingClientRect().left - bar.getBoundingClientRect().left;
      setMenu(false);
      setPhase("measuring");
    } else if (!state.open && (phase === "open" || phase === "measuring")) {
      returnFocus.current = rootRef.current?.contains(document.activeElement) ?? false;
      setMenu(false);
      setPhase("closing");
    }
  }, [state.open, phase]);

  // A command opens the row with focus on its pills.
  const asked = useRef(state.openAsk);
  useEffect(() => {
    if (state.openAsk !== asked.current) {
      asked.current = state.openAsk;
      byKey.current = true;
    }
  }, [state.openAsk]);

  // Measured once every pill is in the row: how many fit, where the row
  // sits (centred on the bar), and where each pill glides from - the pill
  // it opened out of.
  useLayoutEffect(() => {
    if (phase !== "measuring") return;
    const bar = rootRef.current?.offsetParent;
    const limits = room();
    if (!bar || !limits) {
      setPhase("open");
      return;
    }
    // Rounding each pill separately can shrink a full row just enough to ellipsize a name.
    const barWidth = bar.getBoundingClientRect().width;
    const width = (id: string) => pillRefs.current.get(id)?.getBoundingClientRect().width ?? 0;
    const fold = 26;
    const more = moreRef.current?.getBoundingClientRect().width ?? 0;
    const roomWidth = Math.max(0, limits.right - limits.left - 2 * EDGE_PX);
    const shown = projects.map((project) => project.id);
    let needed = shown.reduce((sum, id) => sum + width(id) + GAP_PX, width("all") + fold + GAP_PX);
    if (needed > roomWidth) {
      needed += more + GAP_PX;
      // Keep the chosen project in order, counting its own width even when it was in +N.
      while (shown.length > 1 && needed > roomWidth) {
        const [removed] = shown.splice(shown.at(-1) === focus ? -2 : -1, 1);
        if (removed !== undefined) needed -= width(removed) + GAP_PX;
      }
    }
    const rowWidth = Math.min(roomWidth, needed);
    // Centred on the bar, the same line as the folded pill, held inside the room.
    const centred = (barWidth - rowWidth) / 2;
    const left = Math.max(
      limits.left + EDGE_PX,
      Math.min(centred, limits.right - EDGE_PX - rowWidth),
    );
    const from: Record<string, number> = {};
    let x = limits.rtl ? left + rowWidth : left;
    const place = (id: string, size: number) => {
      from[id] = anchor.current - (limits.rtl ? x - size : x);
      x += (limits.rtl ? -1 : 1) * (size + GAP_PX);
    };
    place("all", width("all"));
    // Only a lone project can still be too wide; its label takes the ellipsis.
    for (const id of shown) place(id, width(id) - (needed - rowWidth));
    if (shown.length < projects.length) place("more", more);
    place("fold", fold);
    const inset = limits.rtl ? left : barWidth - left - rowWidth;
    setPlacement({
      left,
      shown,
      from,
      maxWidth: limits.right - EDGE_PX - left,
      menuInset: inset + fold + GAP_PX,
    });
    setStop(focus ?? "all");
    setPhase("open");
  });

  useEffect(() => {
    if (phase !== "open" || !byKey.current) return;
    byKey.current = false;
    pillRefs.current.get(focus ?? "all")?.focus({ preventScroll: true });
  }, [phase, focus]);

  // Closing plays back, then the pill is drawn again and takes focus back.
  useEffect(() => {
    if (phase !== "closing") return;
    const duration = rootRef.current ? motionToken(rootRef.current, "--dur-quick") : 0;
    const timer = window.setTimeout(() => {
      setPhase("closed");
      setPlacement(null);
    }, duration);
    return () => window.clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (phase === "closed" && returnFocus.current) {
      returnFocus.current = false;
      pillRef.current?.focus({ preventScroll: true });
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== "open") return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) projectFocus.setOpen(false);
    };
    const resized = () => projectFocus.setOpen(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resized);
    window.addEventListener("blur", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", resized);
      window.removeEventListener("blur", resized);
    };
  }, [phase]);

  // The pill leaves with its row when the projects drop below two.
  useEffect(() => {
    if (!pillShown && state.open) projectFocus.setOpen(false);
  }, [pillShown, state.open]);

  const pick = (id: string) => projectFocus.pick(id === "all" ? null : id);
  // A press from the keyboard (Enter or Space: a click with no pointer
  // detail) puts focus on the row's pills, as the command does.
  const openRow = (event: React.MouseEvent) => {
    if (event.detail === 0) byKey.current = true;
    projectFocus.setOpen(true);
  };

  const onRowKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (menu) {
        setMenu(false);
        if (moreRef.current) focusWithRing(moreRef.current, { preventScroll: true });
      } else projectFocus.setOpen(false);
      return;
    }
    const target = event.target as HTMLElement;
    const order = ["all", ...(placement?.shown ?? [])];
    const at = order.indexOf(target.dataset.pfId ?? "");
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % order.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at - 1 + order.length) % order.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? order.length - 1
              : -1;
    if (to < 0) return;
    event.preventDefault();
    const id = order[to] ?? "all";
    setStop(id);
    pillRefs.current.get(id)?.focus();
  };

  if (!pillShown && phase === "closed") return null;

  if (phase === "closed") {
    const name = focused ? focused.name : m.shellProjectAll();
    const counts: CountsOf = focused ?? {
      waiting: pills?.waiting ?? 0,
      working: pills?.working ?? 0,
      idle: pills?.idle ?? 0,
    };
    return (
      <div ref={rootRef} data-project-focus="closed">
        <SummaryPill
          ref={pillRef}
          name={name}
          counts={counts}
          focused={focused !== null}
          keys={openKeys}
          onOpen={openRow}
        />
        {focused && (
          <IconButton
            label={m.shellProjectShowAll()}
            size={22}
            {...clearKeys}
            data-project-focus-clear=""
            onClick={() => projectFocus.pick(null)}
          >
            {clearIcon}
          </IconButton>
        )}
        {focused && elsewhere > 0 && (
          <button
            type="button"
            className="fm-pf-tail"
            data-project-focus-elsewhere=""
            onClick={openRow}
          >
            {elsewhereWords(elsewhere)}
          </button>
        )}
      </div>
    );
  }

  const measuring = phase === "measuring" || placement === null;
  const shownIds = measuring ? projects.map((project) => project.id) : placement.shown;
  const hidden = projects.filter((project) => !shownIds.includes(project.id));
  const slide = (id: string, index: number): React.CSSProperties =>
    ({
      "--pf-from": `${placement?.from[id] ?? 0}px`,
      "--pf-delay": `${Math.min(index * STAGGER_MS, STAGGER_LAST_MS)}ms`,
    }) as React.CSSProperties;
  const keep = phase === "closing" ? (focus ?? "all") : null;
  // Measure +N with room for its waiting count before deciding which pills fit.
  const overflow = measuring ? projects : hidden;
  const hiddenWaiting = overflow.reduce((sum, project) => sum + project.waiting, 0);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc and the arrows move inside the row
    <div
      ref={rootRef}
      data-project-focus={measuring ? "measuring" : phase}
      style={{ left: placement?.left ?? 0, maxWidth: placement?.maxWidth }}
      onKeyDown={onRowKey}
    >
      <div data-project-focus-row="" role="radiogroup" aria-label={m.shellProjectFocusRow()}>
        {items
          .filter((item) => item.id === "all" || shownIds.includes(item.id))
          .map((item, index) => (
            <OptionPill
              key={item.id}
              item={item}
              checked={(focus ?? "all") === item.id}
              stop={stop === item.id}
              keep={keep === item.id}
              slide={slide(item.id, index)}
              onPick={pick}
              setRef={setRef}
            />
          ))}
      </div>
      {overflow.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          className="fm-pf-pill fm-pf-slide"
          data-project-focus-more=""
          aria-haspopup="dialog"
          aria-expanded={menu ? "true" : "false"}
          aria-label={m.shellProjectMoreCount({ count: overflow.length })}
          style={slide("more", shownIds.length + 1)}
          onClick={() => setMenu((was) => !was)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown") return;
            event.preventDefault();
            setMenu(true);
          }}
        >
          <span
            className="fm-pf-n"
            dir="ltr"
            style={{ color: "inherit" }}
          >{`+${formatNumber(overflow.length)}`}</span>
          <Counts waiting={hiddenWaiting} working={0} idle={0} />
        </button>
      )}
      <span className="fm-pf-slide" style={slide("fold", shownIds.length + 2)}>
        <IconButton
          label={m.shellProjectCloseRow()}
          keys="Esc"
          aria-keyshortcuts="Escape"
          size={26}
          data-project-focus-fold=""
          onClick={() => projectFocus.setOpen(false)}
        >
          {arrow(true)}
        </IconButton>
      </span>
      {menu && hidden.length > 0 && (
        <MoreMenu
          projects={projects}
          hidden={hidden}
          inset={placement?.menuInset ?? EDGE_PX}
          onPick={pick}
        />
      )}
    </div>
  );
}

function SummaryPill({
  ref,
  name,
  counts,
  focused,
  keys,
  onOpen,
}: {
  ref: React.Ref<HTMLButtonElement>;
  name: string;
  counts: CountsOf;
  focused: boolean;
  keys: CommandKeys;
  onOpen: (event: React.MouseEvent) => void;
}) {
  const words = wordsOf(name, counts);
  const rest = useRestLabel(words, { keys: keys.keys });
  const restRef = rest.ref;
  const setRef = useCallback(
    (node: HTMLButtonElement | null) => {
      restRef(node);
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.RefObject<HTMLButtonElement | null>).current = node;
    },
    [ref, restRef],
  );
  return (
    <button
      {...rest}
      ref={setRef}
      type="button"
      className="fm-pf-pill"
      data-project-focus-pill=""
      data-pf-focused={focused ? "" : undefined}
      aria-haspopup="true"
      aria-expanded="false"
      aria-label={m.shellProjectFocusPill({ words })}
      aria-keyshortcuts={keys["aria-keyshortcuts"]}
      data-key-command={keys["data-key-command"]}
      onClick={onOpen}
    >
      <bdi className="fm-pf-name">{name}</bdi>
      <Counts waiting={counts.waiting} working={counts.working} idle={counts.idle} />
      <span className="fm-pf-arrow">{arrow(false)}</span>
    </button>
  );
}

/** A fold can expand a letter (İ becomes i and a combining dot). Mark the original letters. */
function matchedName(name: string, term: string) {
  if (!term) return name;
  const folded = foldForSearch(name);
  const at = folded.indexOf(term);
  if (at < 0) return null;
  let start = at;
  let end = at + term.length;
  if (name.length !== folded.length) {
    let offset = 0;
    start = 0;
    end = 0;
    for (const letter of name) {
      offset += foldForSearch(letter).length;
      end += letter.length;
      if (offset <= at) start = end;
      if (offset >= at + term.length) break;
    }
  }
  return (
    <>
      {name.slice(0, start)}
      <mark>{name.slice(start, end)}</mark>
      {name.slice(end)}
    </>
  );
}

function MoreMenu({
  projects,
  hidden,
  inset,
  onPick,
}: {
  projects: readonly ProjectPill[];
  hidden: readonly ProjectPill[];
  inset: number;
  onPick: (id: string) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const term = foldForSearch(query.trim());
  const rows = (term ? projects : hidden).flatMap((project) => {
    const name = matchedName(project.name, term);
    return name === null ? [] : [{ project, name }];
  });
  const ids = rows.map(({ project }) => project.id);
  const at = selectedSearchIndex(ids, selected);
  const active = ids[at];
  const optionId = (index: number) => `${listId}-${index}`;
  const change = (value: string) => {
    if (list.current) list.current.scrollTop = 0;
    setQuery(value);
    setSelected(null);
  };

  useLayoutEffect(() => {
    if (field.current) focusWithRing(field.current, { preventScroll: true });
  }, []);
  // As in command search, a board refresh must not retarget Enter when a project goes away.
  useLayoutEffect(() => {
    if (selected === null && active) setSelected(active);
  }, [selected, active]);
  // A background count update must not undo a wheel scroll.
  useLayoutEffect(() => {
    if (at >= 0) list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [at]);

  return (
    <div
      className="fm-pf-menu"
      role="dialog"
      aria-label={m.shellProjectMoreMenu()}
      data-project-focus-menu=""
      style={{ "--pf-inset": `${inset}px` } as React.CSSProperties}
    >
      <div className="fm-pf-search">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <Input
          ref={field}
          role="combobox"
          aria-label={m.shellProjectSearch()}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active ? optionId(at) : undefined}
          placeholder={m.shellProjectSearch()}
          autoComplete="off"
          spellCheck={false}
          style={{
            flex: 1,
            minWidth: 0,
            padding: 0,
            background: "transparent",
            border: 0,
            boxShadow: "none",
            fontSize: "var(--text-sm)",
          }}
          value={query}
          onChange={(event) => change(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey) return;
            if (event.key === "Enter") {
              event.preventDefault();
              if (active && !event.repeat) onPick(active);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setSelected(
                (current) =>
                  ids[stepSelection(ids.length, selectedSearchIndex(ids, current), step)] ?? null,
              );
            }
          }}
        />
        <span className="fm-pf-total" role="status">
          {term ? (
            <bdi dir="ltr">
              {formatNumber(rows.length)} / {formatNumber(projects.length)}
            </bdi>
          ) : (
            m.shellProjectSearchMore({ count: hidden.length })
          )}
        </span>
        {query && (
          <IconButton
            label={m.shellProjectSearchClear()}
            size={22}
            onClick={() => {
              change("");
              field.current?.focus({ preventScroll: true });
            }}
          >
            {clearIcon}
          </IconButton>
        )}
      </div>
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label={m.projectsPickerList()}
        className="fm-pf-list"
      >
        {rows.map(({ project, name }, index) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox keeps focus and picks the active option on Enter
          <div
            key={project.id}
            id={optionId(index)}
            role="option"
            tabIndex={-1}
            className="fm-pf-item"
            aria-selected={at === index}
            aria-label={wordsOf(project.name, project)}
            data-project-focus-option={project.key}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onPick(project.id)}
          >
            <bdi>{name}</bdi>
            <span className="fm-pf-counts">
              <Counts waiting={project.waiting} working={project.working} idle={project.idle} />
            </span>
          </div>
        ))}
      </div>
      {rows.length === 0 && (
        <div role="status" className="fm-pf-empty">
          {m.projectsPickerNoMatch()}
        </div>
      )}
      <div className="fm-pf-hint">{m.shellProjectSearchHint()}</div>
    </div>
  );
}
