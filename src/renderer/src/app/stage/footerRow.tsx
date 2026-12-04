import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";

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

type Fit = { oversized: readonly string[]; apart: boolean };
const FITS: Fit = { oversized: [], apart: false };

/**
 * One footer group: its actions, then what follows them (Done, Chat). Each
 * group stays on one row while it fits; under an open thread's field
 * (`flowing` false) the column is too narrow for that, so a group wraps
 * there, the default staying last at the trailing edge, and the caller
 * styles the buttons. In the card's own row the default and the choice
 * before it are one item, so a broken row leaves the default beside a
 * choice (design skill ResponseCard footer rule). When the two do not fit
 * side by side with whole words, the default takes a line without another
 * choice instead (Chat may follow it there): a word never splits to keep it
 * company. The default is always
 * last in its group (./footerGroups).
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
  const paired = flowing && actions.length >= 2 && Boolean(actions.at(-1)?.default);

  // No dependencies: a label, key or font change moves the widths without resizing the row.
  useLayoutEffect(() => {
    const group = ref.current;
    const row = group?.parentElement;
    if (!flowing || !group || !row) return;
    const measure = () => {
      const next = fitIn(group, actions, paired, contentWidth(row));
      setFit((last) =>
        last.apart === next.apart && last.oversized.join("\n") === next.oversized.join("\n")
          ? last
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  });

  const drawn = actions.map((action) =>
    draw(action, fit.oversized.includes(action.id) ? OVERSIZED_BUTTON : ROW_BUTTON),
  );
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
      {paired && !fit.apart ? (
        <>
          {drawn.slice(0, -2)}
          <span
            data-card-default-pair=""
            style={{
              display: "flex",
              gap: "var(--space-2)",
              justifyContent: "flex-end",
              ...ROW_BUTTON,
            }}
          >
            {drawn.slice(-2)}
          </span>
        </>
      ) : (
        // Apart, the default follows the choice before it in the row; the
        // two do not fit one line, so it starts a line no choice shares.
        drawn
      )}
      {children}
    </div>
  );
}

/** The width a row's items share: its box without its padding. */
function contentWidth(row: Element): number {
  const style = getComputedStyle(row);
  return row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}

/**
 * Which of the group's buttons have a word wider than `room`, and whether
 * the default and the choice before it need more than `room` side by side.
 * Each button is read at its longest word: out of flow at min-content width
 * with `break-word`, whatever it draws now, so the answer never depends on
 * the last one. Its inline style is restored before anything paints. The
 * actions are the group's first buttons, in order, before Done and Chat.
 */
function fitIn(
  group: HTMLElement,
  actions: readonly { id: string }[],
  paired: boolean,
  room: number,
): Fit {
  const buttons = [
    ...group.querySelectorAll<HTMLElement>(
      ":scope > button, :scope > [data-card-default-pair] > button",
    ),
  ].slice(0, actions.length);
  const widths = buttons.map((button) => {
    const kept = button.style.cssText;
    button.style.position = "absolute";
    button.style.width = "min-content";
    button.style.overflowWrap = "break-word";
    const width = button.getBoundingClientRect().width;
    button.style.cssText = kept;
    return width;
  });
  const over = (width: number) => width > room + 0.5;
  const oversized = actions.filter((_, at) => over(widths[at] ?? 0)).map((action) => action.id);
  // The pair keeps its group's gap between its two buttons.
  const gap = parseFloat(getComputedStyle(group).columnGap) || 0;
  const together = (widths.at(-2) ?? 0) + gap + (widths.at(-1) ?? 0);
  return { oversized, apart: paired && widths.length === actions.length && over(together) };
}
