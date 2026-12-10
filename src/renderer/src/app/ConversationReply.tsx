import { Fragment, type ReactNode } from "react";

const bullet = /^ {0,3}[-+*][ \t]+(\S.*)$/;

function inline(words: string, bold = true): ReactNode {
  // Code spans take precedence over bold. All source text stays in React text nodes.
  const tokens = bold
    ? /(?<!`)`([^`\r\n]+)`(?!`)|(?<!\*)\*\*((?:[^*`\r\n]|`[^`\r\n]+`)+)\*\*(?!\*)/g
    : /(?<!`)`([^`\r\n]+)`(?!`)/g;
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of words.matchAll(tokens)) {
    parts.push(words.slice(end, match.index));
    const [, code, strong] = match;
    if (code !== undefined) parts.push(<code key={match.index}>{code}</code>);
    else if (strong !== undefined)
      parts.push(<strong key={match.index}>{inline(strong, false)}</strong>);
    end = match.index + match[0].length;
  }
  if (end === 0) return words;
  parts.push(words.slice(end));
  return parts;
}

export function ConversationReply({ words }: { words: string }) {
  const lines = words.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let at = 0;
  while (at < lines.length) {
    const start = at;
    const items: ReactNode[] = [];
    for (let item = bullet.exec(lines[at] ?? "")?.[1]; item !== undefined; ) {
      items.push(<li key={at}>{inline(item)}</li>);
      item = bullet.exec(lines[++at] ?? "")?.[1];
    }
    if (items.length) {
      blocks.push(<ul key={start}>{items}</ul>);
    } else {
      do {
        at++;
      } while (at < lines.length && !bullet.test(lines[at] ?? ""));
      blocks.push(<Fragment key={start}>{inline(lines.slice(start, at).join("\n"))}</Fragment>);
    }
  }
  return blocks;
}
