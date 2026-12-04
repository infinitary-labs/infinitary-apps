import { OPEN_EXTERNAL_URL_MAX } from "@shared/channels/shell";
import type { ClosingLink } from "@shared/closingLinks";
import { isSafeCardHref } from "@shared/linkify";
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
        candidate.url.length <= OPEN_EXTERNAL_URL_MAX &&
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
  const rejected = occurrences
    .filter((occurrence) => !linked.has(occurrence))
    .sort((a, b) => a.start - b.start)
    .reduce<{ start: number; end: number }[]>((ranges, occurrence) => {
      const last = ranges.at(-1);
      if (last && occurrence.start <= last.end) last.end = Math.max(last.end, occurrence.end);
      else ranges.push({ start: occurrence.start, end: occurrence.end });
      return ranges;
    }, []);
  const segments = [
    ...safe.map((link) => ({ ...link, kind: "link" as const })),
    ...rejected.map((range) => ({ ...range, kind: "plain" as const })),
  ].sort((a, b) => a.start - b.start);
  let cursor = 0;
  let result = "";
  for (const segment of segments) {
    result += escapeCardText(sentence.slice(cursor, segment.start));
    const text = escapeCardText(sentence.slice(segment.start, segment.end));
    // i18n-exempt: This markup contains only the supplied sentence and label.
    result +=
      segment.kind === "link"
        ? `<a class="inf-mono" href="${escapeCardText(segment.url)}">${text}</a>`
        : `<span data-inf-no-link>${text}</span>`;
    cursor = segment.end;
  }
  return `<p>${result}${escapeCardText(sentence.slice(cursor))}</p>`;
}
