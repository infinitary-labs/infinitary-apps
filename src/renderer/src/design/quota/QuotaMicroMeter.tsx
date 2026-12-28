import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useRestLabel } from "../core/restLabel";
import type { QuotaPace } from "./QuotaMeter";
import { quotaMicroMeterLook } from "./quotaMeterLook";

export type QuotaMicroMeterProps = {
  /** Window label, e.g. "session", "weekly (Opus)". Never truncated. */
  label: string;
  /** 0-100; undefined renders "–" (an unread window is never 0). */
  percentRemaining?: number;
  pace?: QuotaPace;
  /**
   * When the window resets, in full ("resets Jan 3, 05:00"): always drawn
   * after the percent, and in the label on rest and the accessible name.
   */
  resetText?: string;
  /** The linear-pace clock marker (┃), as on QuotaMeter. */
  clockPercent?: number;
  /** A last-known-good reading: dims the bar and number, drops the tint. */
  stale?: boolean;
  style?: React.CSSProperties;
};

/**
 * The instrument form of QuotaMeter (design skill QuotaMicroMeter): label ·
 * 56px bar · percent · reset on ONE line, so the eye reads the low bar and
 * when it comes back. Same tone rules as QuotaMeter - ≤10%
 * forces danger, "ahead" (burning faster than the reset clock) warns,
 * "behind" is calm - plus a percent tint below 50 (warn) and 20 (danger). A
 * stale reading keeps its raw number but dims to tertiary: a last-known-good
 * is never current headroom, and the host says its age in the verdict slot.
 */
/**
 * The meter's accessible name: its window, what is left and when it resets
 * (`session 74% left · resets 3pm`), since the bar and its words are one
 * picture to assistive technology.
 */
export function quotaMeterName(label: string, percentRemaining?: number, resetText?: string) {
  const left =
    typeof percentRemaining === "number"
      ? m.uiQuotaMeterNameLeft({ label, percent: formatNumber(Math.round(percentRemaining)) })
      : m.uiQuotaMeterNameNotRead({ label });
  return [left, resetText].filter(Boolean).join(" · ");
}

export function QuotaMicroMeter({
  label,
  percentRemaining,
  pace = "unknown",
  resetText,
  clockPercent,
  stale = false,
  style,
}: QuotaMicroMeterProps) {
  // The tone rules are apart from the drawing, so the phone colors a window the same way.
  const look = quotaMicroMeterLook({ percentRemaining, pace, clockPercent, stale });
  const color = `var(--${look.bar})`;
  const clock = look.clock;
  const percentColor = `var(--${look.figure})`;
  const fill = look.fill;
  // The label on rest names the window and its reset together, for the
  // pointer and for the keyboard, whose Tab stop the meter is
  // (docs/keyboard.md, "Facts shown on rest").
  const rest = useRestLabel(resetText ? `${label} · ${resetText}` : undefined, { fact: true });
  return (
    <span
      data-testid="quota-micro-meter"
      data-stale={stale ? "true" : undefined}
      role="img"
      aria-label={quotaMeterName(label, percentRemaining, resetText)}
      tabIndex={resetText ? 0 : undefined}
      {...rest}
      style={{
        display: "inline-flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "2px 7px",
        minWidth: 0,
        borderRadius: "var(--radius-s)",
        ...style,
      }}
    >
      {/* The label never truncates: it is what tells two bars apart. */}
      <span
        style={{
          fontSize: "var(--text-xs)",
          letterSpacing: "var(--tracking-label)",
          textTransform: "uppercase",
          color: "var(--fg-3)",
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
      <span
        style={{
          position: "relative",
          display: "block",
          flex: "none",
          width: 56,
          height: 3,
          borderRadius: "calc(2px * var(--corners, 1))",
          background: "var(--bg-3)",
        }}
      >
        <span
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: `${fill}%`,
            borderRadius: "calc(2px * var(--corners, 1))",
            background: color,
            opacity: stale ? 0.4 : 1,
            transition: "width var(--dur-slow) var(--ease-drift)",
          }}
        />
        {clock !== undefined && (
          <span
            data-testid="quota-clock-marker"
            style={{
              position: "absolute",
              top: -2,
              bottom: -2,
              left: `${clock}%`,
              width: 1,
              background: "var(--fg-3)",
            }}
          />
        )}
      </span>
      <span
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: "var(--text-sm)",
          color: percentColor,
          whiteSpace: "nowrap",
        }}
      >
        {look.text}
      </span>
      {/* Whole, on a line of its own, where the host is too narrow for one line. */}
      {resetText && (
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: "var(--text-xs)",
            color: "var(--fg-3)",
          }}
        >
          · {resetText}
        </span>
      )}
    </span>
  );
}
