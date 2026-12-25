import { useRestLabel } from "../design/core/restLabel";

/**
 * What a setting does, kept off the row until someone asks: a small mark
 * after the title that shows the words on rest, to the pointer and to the
 * keyboard alike (docs/keyboard.md, "Facts shown on rest").
 */
export function RowFact({ words }: { words: string }) {
  const rest = useRestLabel(words, { fact: true });
  return (
    <span
      role="img"
      aria-label={words}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a fact shown on rest is a Tab stop of its own.
      tabIndex={0}
      data-row-fact=""
      {...rest}
      style={{
        display: "inline-flex",
        verticalAlign: "-2px",
        marginInlineStart: "var(--space-2)",
        borderRadius: "var(--radius-pill)",
        color: "var(--fg-3)",
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <path d="M12 16v-4M12 8h.01" />
      </svg>
    </span>
  );
}
