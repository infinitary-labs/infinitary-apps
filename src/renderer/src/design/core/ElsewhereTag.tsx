import type React from "react";
import { useRef } from "react";

/**
 * The ember tag over choices this device cannot make, naming where they work
 * (design skill Button, "A choice made on another device"). It names devices
 * as their owner typed them, so unlike a Badge it never uppercases.
 */
export function ElsewhereTag({
  words,
  several,
  pulse,
}: {
  words: string;
  /** More than one place works, which the mark shows. */
  several: boolean;
  /** Raised by each press of a choice under the tag, which pulses it once. */
  pulse: number;
}) {
  // A tag drawn again with an earlier press behind it does not pulse on arrival.
  const atMount = useRef(pulse);
  return (
    <span
      key={pulse}
      data-elsewhere-tag=""
      className={pulse === atMount.current ? undefined : "inf-elsewhere-pulse"}
      style={tag}
    >
      <svg
        aria-hidden="true"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--warn)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0 }}
      >
        {several ? (
          <>
            <path d="M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8" />
            <path d="M10 19v-3.96 3.15M7 19h5" />
            <rect x="16" y="12" width="6" height="10" rx="2" />
          </>
        ) : (
          <>
            <rect x="2" y="3" width="20" height="14" rx="2" />
            <path d="M8 21h8M12 17v4" />
          </>
        )}
      </svg>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{words}</span>
    </span>
  );
}

const tag: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  maxWidth: "100%",
  padding: "3px 9px 3px 7px",
  borderRadius: "var(--radius-s)",
  border: "1px solid color-mix(in srgb, var(--warn) 55%, transparent)",
  background: "var(--warn-dim)",
  color: "var(--fg-1)",
  fontFamily: "var(--font-ui)",
  fontSize: "var(--text-sm)",
  fontWeight: 500,
  lineHeight: 1.35,
};
