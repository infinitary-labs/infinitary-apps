import { Fragment, type ReactNode } from "react";

const bullet = /^( *)[-+*][ \t]+(\S.*)$/;
const fence = /^[ \t]*(?:[-+*][ \t]+)?(?:(`{3,})[^`]*|(~{3,}).*)$/;

function fenceMarker(line: string): string | undefined {
  const match = fence.exec(line);
  return match?.[1] ?? match?.[2];
}

function inline(words: string): ReactNode {
  // Tags are indivisible text, including quoted `>` and Markdown delimiters in attributes.
  const tokens =
    /(?<tag><!--.*?-->|<\/?[A-Za-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>|<![A-Z][^<>]*>)|(?<code>(?<!`)(?<ticks>`+)(?!`)(?<literal>.+?)\k<ticks>(?!`))|(?<bold>(?<![\\*])\*\*(?!\*))/g;
  const parts: ReactNode[] = [];
  let opening: number | undefined;
  let end = 0;
  for (const { 0: spelling, groups, index } of words.matchAll(tokens)) {
    parts.push(words.slice(end, index));
    end = index + spelling.length;
    if (groups?.tag) parts.push(spelling);
    else if (groups?.code) parts.push(<code key={index}>{groups.literal}</code>);
    else if (opening === undefined) {
      opening = parts.length;
      parts.push(spelling);
    } else {
      const contents = parts.splice(opening);
      parts.push(<strong key={index}>{contents.slice(1)}</strong>);
      opening = undefined;
    }
  }
  if (end === 0) return words;
  parts.push(words.slice(end));
  return parts;
}

function fenceEnd(lines: readonly string[], at: number): number | undefined {
  const marker = fenceMarker(lines[at] ?? "");
  if (!marker) return undefined;
  const close = new RegExp(`^\\s*${marker[0]}{${marker.length},}[ \\t]*$`);
  while (++at < lines.length) {
    if (close.test(lines[at] ?? "")) return at + 1;
  }
  return at;
}

function listLine(line: string | undefined) {
  if (!line || fenceMarker(line)) return undefined;
  const match = bullet.exec(line);
  return match?.[1] !== undefined && match[2] !== undefined
    ? { indent: match[1].length, words: match[2] }
    : undefined;
}

function list(lines: readonly string[], start: number, indent: number, depth = 1) {
  const items: ReactNode[] = [];
  let at = start;
  for (let item = listLine(lines[at]); item?.indent === indent; item = listLine(lines[at])) {
    const key = at++;
    const next = listLine(lines[at]);
    const nested =
      next && next.indent > indent && depth < 8
        ? list(lines, at, next.indent, depth + 1)
        : undefined;
    if (nested) at = nested.next;
    items.push(
      <li key={key}>
        {inline(item.words)}
        {nested?.view}
      </li>,
    );
  }
  return { view: <ul key={start}>{items}</ul>, next: at };
}

function topListLine(line: string | undefined) {
  const item = listLine(line);
  return item && item.indent <= 3 ? item : undefined;
}

export function ConversationReply({ words }: { words: string }) {
  const lines = words.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const protectedEnd = fenceEnd(lines, at);
    const item = topListLine(line);
    if (protectedEnd !== undefined) {
      blocks.push(
        <Fragment key={at}>
          {lines.slice(at, protectedEnd).join("\n")}
          {protectedEnd < lines.length ? "\n" : null}
        </Fragment>,
      );
      at = protectedEnd;
    } else if (item) {
      const result = list(lines, at, item.indent);
      blocks.push(result.view);
      at = result.next;
    } else {
      blocks.push(
        <Fragment key={at}>
          {line.startsWith("    ") || line.startsWith("\t") ? line : inline(line)}
          {at + 1 < lines.length && !topListLine(lines[at + 1]) ? "\n" : null}
        </Fragment>,
      );
      at++;
    }
  }
  return blocks;
}
