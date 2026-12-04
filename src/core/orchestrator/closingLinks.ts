import type { ClosingLink } from "@shared/closingLinks";
import { isSafeCardHref } from "@shared/linkify";
import { escapeCardText } from "./cardText";

export function closingSentenceBody(sentence: string, links: ClosingLink[] = []): string {
  const word = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);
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
        (word(Array.from(label)[0]) && word(Array.from(sentence.slice(0, start)).at(-1))) ||
        (word(Array.from(label).at(-1)) && word(Array.from(sentence.slice(end))[0]))
      )
        continue;
      found.push({ label, url, declaration, start, end });
    }
    return found;
  });
  const safe = occurrences
    .filter(
      (candidate) =>
        isSafeCardHref(candidate.url) &&
        occurrences.filter((other) => other.declaration === candidate.declaration).length === 1 &&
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
    result += `${escapeCardText(sentence.slice(cursor, link.start))}<a class="inf-mono" href="${escapeCardText(link.url)}">${escapeCardText(link.label)}</a>`;
    cursor = link.end;
  }
  return `<p>${result}${escapeCardText(sentence.slice(cursor))}</p>`;
}
