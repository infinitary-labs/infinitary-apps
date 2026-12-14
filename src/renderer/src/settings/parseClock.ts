import { regionalLocale } from "@shared/i18n/current";

/** The ten digits as `locale` writes them, so Arabic-Indic or other digits read as numbers. */
function asciiDigits(text: string, locale: string): string {
  const digits = new Intl.NumberFormat(locale, { useGrouping: false });
  let out = text;
  for (let digit = 0; digit <= 9; digit++)
    out = out.replaceAll(digits.format(digit), String(digit));
  return out;
}

/** What a writing is compared by: compatibility forms folded, lower case, no dots or spaces. */
function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[.\s]/g, "");
}

/** The words `locale` puts for a morning and an evening hour, beside the plain `am` and `pm`. */
function periodWords(locale: string): { am: string[]; pm: string[] } {
  const word = (hour: number): string =>
    new Intl.DateTimeFormat(locale, { hour: "numeric", hourCycle: "h12" })
      .formatToParts(new Date(2000, 0, 1, hour))
      .find((part) => part.type === "dayPeriod")?.value ?? "";
  const own = { am: plain(word(9)), pm: plain(word(21)) };
  return {
    am: ["am", own.am].filter((words) => words !== ""),
    pm: ["pm", own.pm].filter((words) => words !== ""),
  };
}

/** The letters `locale` writes around the numbers of a time (`h`, `น.`), which the field shows and so must read. */
function literalLetters(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  const letters = [9, 14].flatMap((hour) =>
    format
      .formatToParts(new Date(2000, 0, 1, hour, 5))
      .filter((part) => part.type === "literal" && /\p{L}/u.test(part.value))
      .map((part) => plain(part.value)),
  );
  return [...new Set(letters)].sort((a, b) => b.length - a.length);
}

/**
 * What a person types in a time field, read as the schedule's own `HH:MM`:
 * `13:05`, `1:05 PM`, `1pm` and `0905` all mean what they say whichever clock
 * Infinitary writes, and so does the writing the window's own language gives
 * its 12-hour times (`오후 2:05`, `2:05 p. m.`, `2:05 م`). Null when the text
 * is no time of day.
 */
export function parseClock(text: string, locale = regionalLocale() ?? "en"): string | null {
  let rest = plain(asciiDigits(text, locale));
  let evening: boolean | null = null;
  const { am, pm } = periodWords(locale);
  // `pm` first and longest first, so a word containing another is not cut short.
  const words = [
    ...pm.map((word) => ({ word, evening: true })),
    ...am.map((word) => ({ word, evening: false })),
  ].sort((a, b) => b.word.length - a.word.length);
  for (const { word, evening: isEvening } of words) {
    if (rest.includes(word)) {
      rest = rest.replace(word, "");
      evening = isEvening;
      break;
    }
  }
  for (const letters of literalLetters(locale)) rest = rest.replace(letters, "");
  const single = /^(\d{1,2})(?::?(\d{2}))?([ap])?$/.exec(rest);
  if (!single) return null;
  const [, hourText = "", minuteText = "00", letter] = single;
  if (letter) {
    if (evening !== null) return null;
    evening = letter === "p";
  }
  let hour = Number(hourText);
  const minute = Number(minuteText);
  if (minute > 59) return null;
  if (evening !== null) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (evening ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
