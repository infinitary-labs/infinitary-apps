import type { ClosingLink } from "@shared/closingLinks";
import {
  FRAME_LINK_HREF_MAX,
  isSafeCardHref,
  trimTrailingUrlPunctuation,
  URL_IN_TEXT,
} from "@shared/linkify";
import { escapeCardText } from "./cardText";

export function closingSentenceBody(sentence: string, links: ClosingLink[] = []): string {
  const word = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);
  const at = (text: string, index: number) => {
    const point = text.codePointAt(index);
    return point === undefined ? undefined : String.fromCodePoint(point);
  };
  const before = (text: string, index: number) => {
    if (index <= 0) return undefined;
    const last = text.charCodeAt(index - 1);
    const first = index > 1 ? text.charCodeAt(index - 2) : 0;
    return at(
      text,
      last >= 0xdc00 && last <= 0xdfff && first >= 0xd800 && first <= 0xdbff
        ? index - 2
        : index - 1,
    );
  };
  const counts = links.map(() => 0);
  const occurrences = links.flatMap(({ label, url }, declaration) => {
    if (!label) return [];
    const found: { label: string; url: string; declaration: number; start: number; end: number }[] =
      [];
    for (
      let start = sentence.indexOf(label);
      start !== -1;
      start = sentence.indexOf(label, start + 1)
    ) {
      const end = start + label.length;
      if (
        (word(at(label, 0)) && word(before(sentence, start))) ||
        (word(before(label, label.length)) && word(at(sentence, end)))
      )
        continue;
      counts[declaration] = (counts[declaration] ?? 0) + 1;
      found.push({ label, url, declaration, start, end });
    }
    return found;
  });
  const safe = occurrences
    .filter(
      (candidate) =>
        // The note is a card body: its frame drops a link message past this length.
        candidate.url.length <= FRAME_LINK_HREF_MAX &&
        isSafeCardHref(candidate.url) &&
        counts[candidate.declaration] === 1 &&
        !occurrences.some(
          (other) =>
            other.declaration !== candidate.declaration &&
            candidate.start < other.end &&
            other.start < candidate.end,
        ),
    )
    .sort((a, b) => a.start - b.start);
  const linked = new Set(safe);
  const boundaries = occurrences.flatMap(({ start, end }) => [start, end]).sort((a, b) => a - b);
  const blocked: { start: number; end: number }[] = occurrences.filter(
    (occurrence) => !linked.has(occurrence),
  );
  // Overlapping original tokens share one boundary: splitting either must not create a shorter link.
  const tokens: { start: number; end: number }[] = [];
  for (const pattern of [URL_IN_TEXT, "[A-Za-z0-9_-]+"]) {
    for (const match of sentence.matchAll(new RegExp(pattern, "gi"))) {
      const start = match.index ?? 0;
      const end =
        start +
        (pattern === URL_IN_TEXT
          ? trimTrailingUrlPunctuation(match[0]).url.length
          : match[0].length);
      tokens.push({ start, end });
    }
  }
  const joined = tokens
    .sort((a, b) => a.start - b.start)
    .reduce<{ start: number; end: number }[]>((merged, token) => {
      const last = merged.at(-1);
      if (last && token.start < last.end) last.end = Math.max(last.end, token.end);
      else merged.push({ ...token });
      return merged;
    }, []);
  let boundary = 0;
  for (const token of joined) {
    while (boundary < boundaries.length && (boundaries[boundary] ?? token.end) <= token.start)
      boundary++;
    if ((boundaries[boundary] ?? token.end) < token.end) blocked.push(token);
  }
  const ranges = blocked
    .sort((a, b) => a.start - b.start)
    .reduce<{ start: number; end: number }[]>((merged, occurrence) => {
      const last = merged.at(-1);
      if (last && occurrence.start <= last.end) last.end = Math.max(last.end, occurrence.end);
      else merged.push({ start: occurrence.start, end: occurrence.end });
      return merged;
    }, []);
  let rangeIndex = 0;
  const plain = (start: number, end: number) => {
    let result = "";
    let cursor = start;
    while (rangeIndex < ranges.length) {
      const range = ranges[rangeIndex];
      if (!range || range.start >= end) break;
      if (range.end <= cursor) {
        rangeIndex++;
        continue;
      }
      const from = Math.max(cursor, range.start);
      const to = Math.min(end, range.end);
      result += escapeCardText(sentence.slice(cursor, from));
      // i18n-exempt: The span contains only the supplied sentence.
      result += `<span data-inf-no-link>${escapeCardText(sentence.slice(from, to))}</span>`;
      cursor = to;
      if (range.end <= end) rangeIndex++;
      else break;
    }
    return result + escapeCardText(sentence.slice(cursor, end));
  };
  let cursor = 0;
  let result = "";
  for (const link of safe) {
    result += plain(cursor, link.start);
    // i18n-exempt: The link contains only the supplied sentence and URL.
    result += `<a class="inf-mono" href="${escapeCardText(link.url)}">${escapeCardText(link.label)}</a>`;
    cursor = link.end;
  }
  return `<p>${result}${plain(cursor, sentence.length)}</p>`;
}
