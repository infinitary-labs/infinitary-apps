export const LARGE_PART_TITLE = "Seating plan for the hall";
export const LARGE_PART_CAPTION = "Fourteen hundred seats, one square each";

/** The card's opening paragraph, longer than the 240 characters of a part's words a note quotes. */
export const LARGE_PART_WORDS =
  "Every seat in the hall, as booked for Saturday. The front row is kept for the choir, the two blocks by the doors stay empty for wheelchairs and prams, and the back three rows open only once the rest of the hall is full, so say which rows should change before the tickets go out on Thursday.";

/**
 * Issue 3059's card: a figure whose inline drawing holds 1,400 shapes. The body stays within the
 * 65,536 characters a card's author may send, and the figure's normalized markup, which spells out
 * each shape's closing tag, passes the 65,536 a note's key takes.
 */
const seats = Array.from(
  { length: 1_400 },
  (_, at) => `<rect x="${(at % 50) * 15}" y="${Math.floor(at / 50) * 10}" width="9" height="8"/>`,
).join("");
export const LARGE_PART_BODY = `<p>${LARGE_PART_WORDS}</p><figure><svg viewBox="0 0 750 280" width="100%" fill="var(--accent)" role="img" aria-label="${LARGE_PART_CAPTION}">${seats}</svg><figcaption>${LARGE_PART_CAPTION}</figcaption></figure>`;
