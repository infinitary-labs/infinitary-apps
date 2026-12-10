import { Fragment, type ReactNode } from "react";

const bullet = /^( *)[-+*][ \t]+(\S.*)$/;
const fence = /^[ \t]*(?:[-+*][ \t]+)?(?:(`{3,})[^`]*|(~{3,}).*)$/;
const closingFence = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

function fenceMarker(line: string): string | undefined {
  const match = fence.exec(line);
  return match?.[1] ?? match?.[2];
}

type LiteralText = (text: string) => string;

function shieldTags(words: string) {
  // Block and inline syntax must see a tag or comment as one opaque token, even across lines.
  const tags: string[] = [];
  const text = words.replace(
    /\uE000|<!--[\s\S]*?-->|<\/?[A-Za-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>|<![A-Z][^<>]*>/g,
    (tag) => `\uE000${tags.push(tag) - 1}\uE000`,
  );
  const keys = /\uE000(\d+)\uE000/g;
  return {
    text,
    literal: (value: string) => value.replace(keys, (key, at) => tags[Number(at)] ?? key),
  };
}

function inline(words: string, literal: LiteralText): ReactNode {
  const tokens =
    /(?<code>(?<!`)(?<ticks>`+)(?!`)(?<body>.+?)(?<!`)\k<ticks>(?!`))|(?<bold>(?<![\\*])\*\*(?!\*))/g;
  const parts: ReactNode[] = [];
  let opening: number | undefined;
  let end = 0;
  for (const { 0: spelling, groups, index } of words.matchAll(tokens)) {
    parts.push(literal(words.slice(end, index)));
    end = index + spelling.length;
    if (groups?.body !== undefined) parts.push(<code key={index}>{literal(groups.body)}</code>);
    else if (opening !== undefined && /\S/.test(words[index - 1] ?? "")) {
      const contents = parts.splice(opening);
      parts.push(<strong key={index}>{contents.slice(1)}</strong>);
      opening = undefined;
    } else if (opening === undefined && /\S/.test(words[end] ?? "")) {
      opening = parts.length;
      parts.push(spelling);
    } else parts.push(spelling);
  }
  if (end === 0) return literal(words);
  parts.push(literal(words.slice(end)));
  return parts;
}

function fenceEnd(lines: readonly string[], at: number): number | undefined {
  const marker = fenceMarker(lines[at] ?? "");
  if (!marker) return undefined;
  while (++at < lines.length) {
    const close = closingFence.exec(lines[at] ?? "")?.[1];
    if (close && close[0] === marker[0] && close.length >= marker.length) return at + 1;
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

function list(
  lines: readonly string[],
  literal: LiteralText,
  start: number,
  indent: number,
  depth = 1,
) {
  const items: ReactNode[] = [];
  let at = start;
  for (let item = listLine(lines[at]); item?.indent === indent; item = listLine(lines[at])) {
    const key = at++;
    const content: ReactNode[] = [<Fragment key={key}>{inline(item.words, literal)}</Fragment>];
    while (at < lines.length) {
      let nextAt = at;
      while (nextAt < lines.length && !lines[nextAt]?.trim()) nextAt++;
      const next = listLine(lines[nextAt]);
      if (next) {
        if (next.indent <= indent || depth >= 8) break;
        const nested = list(lines, literal, nextAt, next.indent, depth + 1);
        content.push(nested.view);
        at = nested.next;
        continue;
      }
      const continuation = lines[nextAt] ?? "";
      if (!continuation.startsWith(" ".repeat(indent + 2))) break;
      const paragraphBreak = nextAt === at ? "\n" : "\n\n";
      at = nextAt;
      const end = fenceEnd(lines, at);
      if (end !== undefined) {
        content.push(
          <Fragment key={at}>
            {paragraphBreak}
            {literal(lines.slice(at, end).join("\n"))}
          </Fragment>,
        );
        at = end;
      } else {
        content.push(
          <Fragment key={at}>
            {paragraphBreak}
            {inline(continuation.trimStart(), literal)}
          </Fragment>,
        );
        at++;
      }
    }
    items.push(<li key={key}>{content}</li>);
  }
  return { view: <ul key={start}>{items}</ul>, next: at };
}

function topListLine(line: string | undefined) {
  const item = listLine(line);
  return item && item.indent <= 3 ? item : undefined;
}

export function ConversationReply({ words }: { words: string }) {
  const { text, literal } = shieldTags(words);
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const protectedEnd = fenceEnd(lines, at);
    const item = topListLine(line);
    if (protectedEnd !== undefined) {
      blocks.push(
        <Fragment key={at}>
          {literal(lines.slice(at, protectedEnd).join("\n"))}
          {protectedEnd < lines.length ? "\n" : null}
        </Fragment>,
      );
      at = protectedEnd;
    } else if (item) {
      const result = list(lines, literal, at, item.indent);
      blocks.push(result.view);
      at = result.next;
    } else {
      blocks.push(
        <Fragment key={at}>
          {line.startsWith("    ") || line.startsWith("\t") ? literal(line) : inline(line, literal)}
          {at + 1 < lines.length && !topListLine(lines[at + 1]) ? "\n" : null}
        </Fragment>,
      );
      at++;
    }
  }
  return blocks;
}
