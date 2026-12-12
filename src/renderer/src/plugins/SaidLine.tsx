import * as m from "@shared/i18n/messages.generated";
import type { PanelSummaryLine } from "@shared/personal/contracts";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FeedLine } from "../design";
import { useOverflowTitle } from "../design/core/overflowTitle";
import { motionEase, motionToken } from "../design/motion";
import { peekFeedLine, sameRecordedFeedLine } from "./panelPoint";
import { type LineTransition, panelRail } from "./panelRail";
import { taskPeek } from "./point/taskPeek";

/** Each line holds the header at least this long while newer lines wait. */
export const SAID_LINE_DWELL_MS = 700;
/** A burst skips to its newest lines: the reader only ever needs these many. */
export const SAID_LINE_QUEUE_KEEP = 2;

/** A line's identity: a new one is what the panel says, not its age ticking on. */
function lineKey(line: PanelSummaryLine): string {
  return `${line.tone ?? ""}|${line.lead ?? ""}|${line.line}`;
}

type Shown = { line: PanelSummaryLine; gen: number; rise: boolean };

/**
 * The line a collapsed panel said it holds (`PanelSummaryLine`), in its
 * title's place: the row the removed whisper above the message box drew
 * (a dot in its tone, the lead in mono, the words cut with an ellipsis),
 * as a button that opens the panel. Resting the pointer reads it whole.
 *
 * The line shown on mounting rests. An ordinary update with new words
 * rises in over `--dur-med` while the one it replaces lifts out over
 * `--dur-fast`. Each holds the header `SAID_LINE_DWELL_MS`, and a burst
 * keeps only its newest `SAID_LINE_QUEUE_KEEP`. Under reduced motion the
 * shared rule zeroes both durations, so every move is a cut. When the
 * selected project changes, built-in Activity holds the shown line still
 * until the matching reply replaces or clears it without animation.
 *
 * A replacement row takes keyboard focus if the old row held it. This
 * check runs as the old row leaves, not when the swap was scheduled:
 * React draws the swap a task later, and Shift+Tab can land on the old row
 * in between.
 */
export function SaidLine({
  line,
  transition,
  panelTitle,
  onOpen,
}: {
  line: PanelSummaryLine;
  transition?: LineTransition;
  panelTitle: string;
  onOpen: () => void;
}) {
  const [shown, setShown] = useState<Shown>({ line, gen: 0, rise: false });
  const [outgoing, setOutgoing] = useState<Shown | null>(null);
  const queue = useRef<PanelSummaryLine[]>([]);
  const shownRef = useRef(shown);
  const lastShownAt = useRef(0);
  const pump = useRef<number | undefined>(undefined);
  // The shown line held focus as it left, so the one replacing it takes it.
  const handOff = useRef(false);
  // `line` changes identity on every summary, its age ticking on beside
  // it; only its words make it a new line.
  const latest = useRef(line);
  latest.current = line;
  const said = lineKey(line);
  const lastTransition = useRef(transition);
  useLayoutEffect(() => {
    const firstAnswer = typeof transition === "number" && transition !== lastTransition.current;
    lastTransition.current = transition;
    if (transition !== "hold" && !firstAnswer) return;
    window.clearTimeout(pump.current);
    pump.current = undefined;
    queue.current = [];
    setOutgoing(null);
    const before = shownRef.current;
    const newWords = lineKey(line) !== lineKey(before.line);
    if (newWords) lastShownAt.current = Date.now();
    if (line === before.line && !before.rise) return;
    const settled = { line, gen: before.gen + Number(newWords), rise: false };
    shownRef.current = settled;
    setShown(settled);
  }, [line, transition]);
  useLayoutEffect(() => {
    if (typeof transition === "number" && shown === shownRef.current)
      panelRail.noteActivityPaint(transition, shown.line);
  }, [shown, transition]);
  const activity = transition !== undefined;
  useLayoutEffect(() => (activity ? panelRail.forgetActivityPaint : undefined), [activity]);

  useEffect(() => {
    if (transition === "hold") return;
    const last = queue.current.at(-1) ?? shownRef.current.line;
    if (lineKey(last) === said) return;
    queue.current = [...queue.current, latest.current].slice(-SAID_LINE_QUEUE_KEEP);
    const next = () => {
      pump.current = undefined;
      const upcoming = queue.current.shift();
      if (!upcoming) return;
      const replaced = shownRef.current;
      const entering = { line: upcoming, gen: replaced.gen + 1, rise: true };
      shownRef.current = entering;
      lastShownAt.current = Date.now();
      setOutgoing(replaced);
      setShown(entering);
      if (queue.current.length > 0) pump.current = window.setTimeout(next, SAID_LINE_DWELL_MS);
    };
    if (pump.current === undefined) {
      const wait = Math.max(0, lastShownAt.current + SAID_LINE_DWELL_MS - Date.now());
      pump.current = window.setTimeout(next, wait);
    }
  }, [said, transition]);
  useEffect(() => () => window.clearTimeout(pump.current), []);

  return (
    <span style={{ position: "relative", display: "block", flex: 1, minWidth: 0 }}>
      {outgoing && (
        <Row
          // Its own key: the row that showed it unmounts, and this one mounts to leave.
          key={`out-${outgoing.gen}`}
          line={outgoing.line}
          leaving
          onLeft={() => setOutgoing((now) => (now?.gen === outgoing.gen ? null : now))}
        />
      )}
      <Row
        key={`in-${shown.gen}`}
        line={shown.line}
        entering={shown.rise}
        handOff={handOff}
        panelTitle={panelTitle}
        onOpen={onOpen}
      />
    </span>
  );
}

function Row({
  line,
  entering = false,
  leaving = false,
  handOff,
  panelTitle,
  onOpen,
  onLeft,
}: {
  line: PanelSummaryLine;
  entering?: boolean;
  leaving?: boolean;
  /** The shown line's hand-off of focus, which a leaving row has none of. */
  handOff?: RefObject<boolean>;
  panelTitle?: string;
  onOpen?: () => void;
  onLeft?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const left = useRef(onLeft);
  // React runs a removed row's cleanup before it takes the row's button out
  // of the page, and the new row's layout effect later in the same commit:
  // the old row reads focus as it leaves, wherever focus landed since the
  // swap was scheduled, and the new row takes it before the frame the
  // shell's lost-focus guard reads, so focus never falls to the message box.
  useLayoutEffect(() => {
    const button = ref.current;
    if (!button || !handOff) return;
    if (handOff.current) {
      handOff.current = false;
      button.focus({ preventScroll: true });
    }
    return () => {
      handOff.current = button.ownerDocument.activeElement === button;
    };
  }, [handOff]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || (!entering && !leaving)) return;
    const duration = motionToken(el, leaving ? "--dur-fast" : "--dur-med");
    if (duration <= 0) {
      if (leaving) left.current?.();
      return;
    }
    const rise = motionToken(el, "--move-stack");
    const motion = el.animate(
      leaving
        ? [
            { opacity: 1, transform: "none" },
            { opacity: 0, transform: `translateY(${-rise / 2}px)` },
          ]
        : [
            { opacity: 0, transform: `translateY(${rise}px)` },
            { opacity: 1, transform: "none" },
          ],
      { duration, easing: motionEase(el), fill: "both" },
    );
    if (leaving)
      motion.finished.then(
        () => left.current?.(),
        () => {},
      );
    return () => motion.cancel();
  }, [entering, leaving]);
  const words = line.lead ? `${line.lead} ${line.line}` : line.line;
  const lineFit = useOverflowTitle(leaving || line.feed ? undefined : words);
  const quiet = useRef(false);
  const held = useRef<ReturnType<typeof peekFeedLine>>(null);
  const release = useCallback(() => {
    const peek = held.current;
    held.current = null;
    if (peek && taskPeek.get() === peek) taskPeek.release(peek.page);
  }, []);
  const rest = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !line.feed) return release();
      const page = node.closest<HTMLElement>("[data-side-panel]");
      if (!page || leaving || quiet.current) return;
      const { top, right, bottom, left } = node.getBoundingClientRect();
      held.current = peekFeedLine(
        { line: line.feed, box: { top, right, bottom, left } },
        page,
        null,
      );
    },
    [leaving, line.feed, release],
  );
  useLayoutEffect(() => {
    const peek = held.current;
    if (!peek || taskPeek.get() !== peek) return;
    if (!line.feed || !peek.line || !sameRecordedFeedLine(line.feed, peek.line)) rest(ref.current);
  }, [line.feed, rest]);
  useLayoutEffect(() => release, [release]);
  return (
    <button
      ref={ref}
      type="button"
      // Named for what it does, so it never collides with a control that
      // shares a word with the line; the line itself is its description.
      aria-label={leaving ? undefined : m.panelSaidLineOpen({ panelTitle: String(panelTitle) })}
      aria-description={leaving ? undefined : words}
      aria-hidden={leaving || undefined}
      tabIndex={leaving ? -1 : undefined}
      data-panel-summary-line={leaving ? undefined : ""}
      data-panel-summary-line-leaving={leaving ? "" : undefined}
      title={lineFit.title}
      onPointerEnter={(event) => {
        quiet.current = false;
        rest(event.currentTarget);
      }}
      onPointerLeave={() => {
        quiet.current = false;
        rest(null);
      }}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) rest(event.currentTarget);
      }}
      onBlur={() => {
        quiet.current = false;
        rest(null);
      }}
      onPointerDown={() => {
        quiet.current = true;
        rest(null);
      }}
      onKeyDown={(event) => {
        if (line.feed && !leaving && event.key === "Escape") {
          quiet.current = true;
          rest(null);
          event.stopPropagation();
        }
      }}
      onClick={() => {
        rest(null);
        onOpen?.();
      }}
      style={{
        appearance: "none",
        background: "none",
        border: 0,
        padding: 0,
        font: "inherit",
        color: "inherit",
        textAlign: "start",
        cursor: "pointer",
        display: "block",
        width: "100%",
        borderRadius: "var(--radius-s)",
        ...(leaving ? { position: "absolute", inset: 0, pointerEvents: "none" } : {}),
      }}
    >
      <FeedLine
        tone={line.tone ?? "neutral"}
        kind={line.tone}
        taskKey={line.lead}
        style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}
      >
        <span data-panel-summary-words="" ref={lineFit.ref}>
          {line.line}
        </span>
      </FeedLine>
    </button>
  );
}
