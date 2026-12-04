import type { CSSProperties, ReactNode } from "react";

/**
 * A footer button in a card's own button row: it starts at its longest word
 * and grows up to its whole label, so its group breaks a row only when the
 * buttons cannot keep every word whole beside each other (Ctrl+1 keys on the
 * narrowest card). The row's line breaks read these starting widths, so no
 * button on a shared line is squeezed below a word. A button alone on its
 * line may still shrink to the row, its one oversized word then breaking
 * with `overflowWrap: break-word`, so the whole control stays inside the card.
 */
export const FOOTER_ROW_BUTTON: CSSProperties = {
  flex: "1 1 min-content",
  minWidth: 0,
  maxWidth: "max-content",
};

/**
 * A footer group's buttons as its row lays them out. In the card's own row
 * (`flowing`) the default and the choice before it are one item, so a
 * broken row never leaves the default alone (design skill ResponseCard
 * footer rule). The pair keeps one line, so the row reads it as wide as
 * both buttons' longest words; only an oversized word, wider than the row
 * beside its partner, makes the two give way together. The default is
 * always last in its group (./footerGroups).
 */
export function footerRow<A extends { id: string; default?: boolean | undefined }>(
  actions: readonly A[],
  flowing: boolean,
  draw: (action: A) => ReactNode,
): ReactNode[] {
  const drawn = actions.map(draw);
  if (!flowing || actions.length < 2 || !actions.at(-1)?.default) return drawn;
  return [
    ...drawn.slice(0, -2),
    <span
      key="default-pair"
      data-card-default-pair=""
      style={{
        display: "flex",
        gap: "var(--space-2)",
        justifyContent: "flex-end",
        ...FOOTER_ROW_BUTTON,
      }}
    >
      {drawn.slice(-2)}
    </span>,
  ];
}
