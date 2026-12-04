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
  let cursor = 0;
  let result = "";
  for (const link of safe) {
    // i18n-exempt: This markup contains only the supplied sentence and label.
    result += `${escapeCardText(sentence.slice(cursor, link.start))}<a class="inf-mono" href="${escapeCardText(link.url)}">${escapeCardText(link.label)}</a>`;
    cursor = link.end;
  }
  return `<p data-inf-no-link>${result}${escapeCardText(sentence.slice(cursor))}</p>`;
}
