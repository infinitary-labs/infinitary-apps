import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useFontsDrawn } from "../fonts";

/**
 * A footer button in a card's own button row: it starts at its longest word
 * and grows up to its whole label, so its group breaks a row only when the
 * buttons cannot keep every word whole beside each other (Ctrl+1 keys on the
 * narrowest card). The row's line breaks read these starting widths, so no
 * button on a shared line is squeezed below a word.
 */
const ROW_BUTTON: CSSProperties = {
  flex: "1 1 min-content",
  minWidth: 0,
  maxWidth: "max-content",
  overflowWrap: "break-word",
};

/**
 * A button whose longest word is wider than the whole row takes a row of
 * its own and breaks that word where the row ends. `anywhere`, unlike
 * `break-word`, lets the label's own box narrow to the row, so the broken
 * word stays inside the button.
 */
const OVERSIZED_BUTTON: CSSProperties = {
  ...ROW_BUTTON,
  flexBasis: "100%",
  overflowWrap: "anywhere",
};

/**
 * The row's reading of its buttons: which have a word wider than the row,
 * which choice keeps the default company, and whether that choice must
 * start a line for the two to share one.
 */
type Fit = { oversized: readonly string[]; companion: string | undefined; broken: boolean };
const FITS: Fit = { oversized: [], companion: undefined, broken: false };

/**
 * One footer group: its actions, then what follows them (Done, Chat). Under
 * an open thread's field (`flowing` false) the caller styles the buttons and
 * the group simply wraps. In the card's own row the default keeps another
 * choice on its line (design skill ResponseCard footer rule): the choice
 * before it when the two fit side by side with whole words, otherwise the
 * nearest earlier choice that does, which is drawn beside it. Only when no
 * choice fits beside it whole does the default take a line without one: a
 * word never splits to keep it company. The default is always last in its
 * group (./footerGroups).
 *
 * The buttons stay children of the group in one order whatever the reading,
 * so a focused button keeps its focus as the row reflows: the companion
 * moves by `order`, and one break item, always mounted, starts its line.
 */
export function FooterGroup<A extends { id: string; default?: boolean | undefined }>({
  actions,
  flowing,
  draw,
  children,
}: {
  actions: readonly A[];
  flowing: boolean;
  draw: (action: A, style: CSSProperties) => ReactNode;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<Fit>(FITS);
  // A new font choice redraws the group, and the effect below reads it again.
  useFontsDrawn();

  // No dependencies: a label or key change moves the widths without resizing the row.
  useLayoutEffect(() => {
    const group = ref.current;
    if (!flowing || !group) return;
    const measure = () => {
      const next = fitIn(group, actions);
      setFit((last) =>
        last.companion === next.companion &&
        last.broken === next.broken &&
        last.oversized.join("\n") === next.oversized.join("\n")
          ? last
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  });

  return (
    <div
      ref={ref}
      style={{
        display: "flex",
        gap: "var(--space-2)",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      {/* Ordered after every other choice and before the companion: when
          shown, it ends the line before the companion. Its negative margins
          cancel the row gap its own empty line would add. */}
      <span
        data-card-footer-break=""
        aria-hidden="true"
        style={{
          order: -1,
          flex: "0 0 100%",
          height: 0,
          marginBlock: "calc(var(--space-2) / -2)",
          display: fit.broken ? undefined : "none",
        }}
      />
      {actions.map((action) =>
        draw(action, {
          ...(fit.oversized.includes(action.id) ? OVERSIZED_BUTTON : ROW_BUTTON),
          // The companion and the default come last among the choices, before Done and Chat.
          order: action.default || action.id === fit.companion ? -1 : -2,
        }),
      )}
      {children}
    </div>
  );
}

/**
 * Reads the group's buttons at their longest words and lays out its lines
 * as the row's own wrapping does. Each item is read out of flow at
 * min-content width, actions with `break-word`, whatever they draw now, so
 * the reading never depends on the last one. All the items are set aside
 * together and read in one layout, then restored before anything paints.
 * Widths and the row are read on screen, under the same arrival scale; the
 * gap is scaled to match. The actions are the group's first items, in order,
 * before Done and Chat.
 */
function fitIn(group: HTMLElement, actions: readonly { id: string; default?: boolean }[]): Fit {
  const room = group.getBoundingClientRect().width;
  const scale = group.offsetWidth > 0 ? room / group.offsetWidth : 1;
  const gap = (parseFloat(getComputedStyle(group).columnGap) || 0) * scale;
  const items = [...group.children].filter(
    (item): item is HTMLElement =>
      item instanceof HTMLElement && !item.hasAttribute("data-card-footer-break"),
  );
  const kept = items.map((item) => item.style.cssText);
  items.forEach((item, at) => {
    item.style.position = "absolute";
    item.style.width = "min-content";
    if (at < actions.length) item.style.overflowWrap = "break-word";
  });
  const widths = items.map((item) => item.getBoundingClientRect().width);
  items.forEach((item, at) => {
    item.style.cssText = kept[at] ?? "";
  });

  const over = (width: number) => width > room + 0.5;
  const oversized = actions.filter((_, at) => over(widths[at] ?? 0)).map((action) => action.id);
  // The width each item asks of its line: an oversized button asks the whole row.
  const asks = widths.map((width) => (over(width) ? room : width));
  const last = actions.length - 1;
  if (last < 1 || !actions[last]?.default || over(widths[last] ?? 0)) {
    return { oversized, companion: undefined, broken: false };
  }
  let companion = -1;
  for (let at = last - 1; at >= 0 && companion < 0; at--) {
    if ((asks[at] ?? 0) + gap + (asks[last] ?? 0) <= room + 0.5) companion = at;
  }
  if (companion < 0) return { oversized, companion: undefined, broken: false };

  // The row's lines without the break, in drawn order.
  const drawn: number[] = [];
  for (let at = 0; at < last; at++) if (at !== companion) drawn.push(at);
  drawn.push(companion, last);
  for (let at = last + 1; at < items.length; at++) drawn.push(at);
  const lineOf = new Map<number, number>();
  let line = 0;
  let used = -1;
  for (const at of drawn) {
    const ask = asks[at] ?? 0;
    if (used >= 0 && used + gap + ask > room + 0.5) {
      line += 1;
      used = -1;
    }
    used = used < 0 ? ask : used + gap + ask;
    lineOf.set(at, line);
  }
  return {
    oversized,
    companion: actions[companion]?.id,
    broken: lineOf.get(companion) !== lineOf.get(last),
  };
}
