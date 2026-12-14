import { formatTime } from "@shared/i18n/format";
import { useState } from "react";
import { Input } from "../design";
import { parseClock } from "./parseClock";

/** A schedule time `HH:MM` as the window's clock writes it: `13:00` or `1:00 PM`. */
export function clockText(value: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return value;
  return formatTime(new Date(2000, 0, 1, Number(match[1]), Number(match[2])), {
    hour: "numeric",
    minute: "2-digit",
  });
}

type ClockFieldProps = Omit<
  React.ComponentProps<typeof Input>,
  "value" | "onChange" | "type" | "ref"
> & {
  /** The time as the schedule keeps it, `HH:MM`, or empty while none is given. */
  value: string;
  /** The typed time as `HH:MM`, or empty while the text is no time. */
  onChange: (value: string) => void;
  ref?: React.Ref<HTMLInputElement>;
};

/**
 * A time of day typed as text on the clock Infinitary writes (Settings,
 * Appearance, Time format), where the browser's own time field takes the
 * computer's clock. What is typed reads as a time whichever clock it is
 * written on; the schedule keeps `HH:MM` and nothing about it changes.
 */
export function ClockField({ value, onChange, onBlur, ...rest }: ClockFieldProps) {
  // The text as typed until the field is left, or null to show the saved time on the clock.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Input
      {...rest}
      type="text"
      inputMode="text"
      autoComplete="off"
      aria-invalid={typed !== null && parseClock(typed) === null ? true : undefined}
      value={typed ?? clockText(value)}
      onChange={(event) => {
        setTyped(event.target.value);
        onChange(parseClock(event.target.value) ?? "");
      }}
      // A time that reads is written on the clock again once the field is left;
      // text that is no time stays, marked, so the person sees what to fix.
      onBlur={(event) => {
        onBlur?.(event);
        if (parseClock(event.target.value) !== null) setTyped(null);
      }}
    />
  );
}
