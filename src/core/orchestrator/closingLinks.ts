import type { ClosingLink } from "@shared/closingLinks";
import { isSafeCardHref } from "@shared/linkify";
import { escapeCardText } from "./cardText";

export function closingSentenceBody(sentence: string, links: ClosingLink[] = []): string {
  const candidates = links.flatMap(({ label, url }) => {
    if (!label) return [];
    const start = sentence.indexOf(label);
    if (start < 0 || sentence.indexOf(label, start + 1) !== -1) return [];
    const end = start + label.length;
    const word = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);
    if (
      (word(label[0]) && word(sentence[start - 1])) ||
      (word(label[label.length - 1]) && word(sentence[end]))
    )
      return [];
    return [{ label, url, start, end }];
  });
  const safe = candidates
    .filter(
      (candidate) =>
        isSafeCardHref(candidate.url) &&
        !candidates.some(
          (other) =>
            other !== candidate && candidate.start < other.end && other.start < candidate.end,
        ),
    )
    .sort((a, b) => a.start - b.start);
  let cursor = 0;
  let result = "";
  for (const link of safe) {
    result += `${escapeCardText(sentence.slice(cursor, link.start))}<a class="inf-mono" href="${escapeCardText(link.url)}">${escapeCardText(link.label)}</a>`;
    cursor = link.end;
  }
  return `<p>${result}${escapeCardText(sentence.slice(cursor))}</p>`;
}
