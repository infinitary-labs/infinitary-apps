/**
 * What a person types in a time field, read as the schedule's own `HH:MM`:
 * `13:05`, `1:05 PM`, `1pm` and `0905` all mean what they say whichever clock
 * Infinitary writes. Null when the text is no time of day.
 */
export function parseClock(text: string): string | null {
  const match = /^\s*(\d{1,2})(?::?(\d{2}))?\s*([ap])?\.?m?\.?\s*$/i.exec(text);
  if (!match) return null;
  const [, hourText = "", minuteText = "00", suffix] = match;
  let hour = Number(hourText);
  const minute = Number(minuteText);
  if (minute > 59) return null;
  if (suffix) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (suffix.toLowerCase() === "p" ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
