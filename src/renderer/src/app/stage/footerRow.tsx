import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useFontsDrawn } from "../fonts";
import "./footerRow.css";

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
 * How far past the row a reading may reach and still fit: the browser lays
 * out in sixty-fourths of a pixel, and the scale division adds float error
 * well under this, while any real overflow is larger.
 */
const FIT_SLACK = 1 / 128;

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
 * so a focused button keeps its focus and every button its key as the row
 * reflows: the companion moves by `order`, one break item, always mounted,
 * starts its line, and the group's reading flow takes Tab along the drawn
 * rows (./footerRow.css).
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
    if (!flowing || !group || actions.length === 0) return;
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
      className="fm-card-footer-group"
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
 * Reads the group's actions at their longest words and lays out their lines
 * as the row's own wrapping does. Each action is read out of flow at
 * min-content width with `break-word`, whatever it draws now, so the reading
 * never depends on the last one; Done and Chat come after the default and
 * cannot change its line, so they are not read. The actions are set aside
 * together and read in one layout, then restored before anything paints.
 * Everything is compared in the row's own fractional layout pixels, as the
 * browser's line breaking does: the on-screen widths are divided by the
 * card's arrival scale, and a reading within FIT_SLACK of the row fits.
 * The actions are the group's first items after the break, in order.
 */
function fitIn(group: HTMLElement, actions: readonly { id: string; default?: boolean }[]): Fit {
  const style = getComputedStyle(group);
  const room = parseFloat(style.width) || 0;
  const scale = room > 0 ? group.getBoundingClientRect().width / room : 1;
  const gap = parseFloat(style.columnGap) || 0;
  const items = [...group.children]
    .filter(
      (item): item is HTMLElement =>
        item instanceof HTMLElement && !item.hasAttribute("data-card-footer-break"),
    )
    .slice(0, actions.length);
  const kept = items.map((item) => item.style.cssText);
  for (const item of items) {
    item.style.position = "absolute";
    item.style.width = "min-content";
    item.style.overflowWrap = "break-word";
  }
  const widths = items.map((item) => item.getBoundingClientRect().width / (scale || 1));
  items.forEach((item, at) => {
    item.style.cssText = kept[at] ?? "";
  });

  const fits = (width: number) => width <= room + FIT_SLACK;
  const oversized = actions.filter((_, at) => !fits(widths[at] ?? 0)).map((action) => action.id);
  // The width each action asks of its line: an oversized button asks the whole row.
  const asks = widths.map((width) => (fits(width) ? width : room));
  const last = actions.length - 1;
  if (last < 1 || !actions[last]?.default || !fits(widths[last] ?? 0)) {
    return { oversized, companion: undefined, broken: false };
  }
  let companion = -1;
  for (let at = last - 1; at >= 0 && companion < 0; at--) {
    if (fits((asks[at] ?? 0) + gap + (asks[last] ?? 0))) companion = at;
  }
  if (companion < 0) return { oversized, companion: undefined, broken: false };

  // The actions' lines without the break, in drawn order.
  const drawn: number[] = [];
  for (let at = 0; at < last; at++) if (at !== companion) drawn.push(at);
  drawn.push(companion, last);
  const lineOf = new Map<number, number>();
  let line = 0;
  let used = -1;
  for (const at of drawn) {
    const ask = asks[at] ?? 0;
    if (used >= 0 && !fits(used + gap + ask)) {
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
