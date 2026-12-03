/**
 * A runbook's Markdown as blocks a window draws as plain elements: headings, paragraphs,
 * lists and code. Only these shapes are read, and no text becomes markup, so a runbook can
 * never put anything on the page but words (docs/runbooks.md, "Viewing a runbook").
 */
export type RunbookBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; text: string };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;

export function runbookBlocks(markdown: string): RunbookBlock[] {
  const blocks: RunbookBlock[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (FENCE.test(line)) {
      endParagraph();
      const code: string[] = [];
      while (++i < lines.length && !FENCE.test(lines[i] ?? "")) code.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endParagraph();
      blocks.push({
        kind: "heading",
        level: Math.min(heading[1]?.length ?? 1, 3) as 1 | 2 | 3,
        text: heading[2] ?? "",
      });
      continue;
    }
    const item = BULLET.exec(line) ?? NUMBERED.exec(line);
    if (item) {
      endParagraph();
      const ordered = NUMBERED.test(line) && !BULLET.test(line);
      const last = blocks[blocks.length - 1];
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[1] ?? "");
      else blocks.push({ kind: "list", ordered, items: [item[1] ?? ""] });
      continue;
    }
    // A wrapped line of the last item belongs to that item, not to a paragraph of its own.
    const last = blocks[blocks.length - 1];
    if (line.trim() && /^\s+\S/.test(line) && last?.kind === "list" && !paragraph.length) {
      last.items[last.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (line.trim()) paragraph.push(line.trim());
    else endParagraph();
  }
  endParagraph();
  return blocks;
}

/** A line's `code` and **bold** runs, so a window can draw each as its own element. */
export type RunbookRun = { text: string; style?: "code" | "bold" };

export function runbookRuns(text: string): RunbookRun[] {
  const runs: RunbookRun[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) runs.push({ text: text.slice(at, match.index) });
    runs.push(
      match[1] !== undefined
        ? { text: match[1], style: "code" }
        : { text: match[2] ?? "", style: "bold" },
    );
    at = match.index + match[0].length;
  }
  if (at < text.length) runs.push({ text: text.slice(at) });
  return runs;
}
