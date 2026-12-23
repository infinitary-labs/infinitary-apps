import { splitCardBodyUrls } from "@shared/linkify";
import type { ReactNode } from "react";
import { usePrivateSites } from "./privateSitesView";
import { KeyedText } from "./TaskKey";

/**
 * A card thread's words with each address the safe opener takes a link, and
 * every recorded task's key in the rest linked as `KeyedText` links it
 * (INF-7045's plan, part 2); plain http links only to loopback names and to
 * those the captain's Private sites list covers. Addresses come first, so a key inside an
 * address never cuts it short. A click, middle click or Enter - only the
 * captain's own - opens the address in the default browser through the
 * app's opener, never by the window following the link.
 */
function LinkedText({ text }: { text: string }) {
  const privateSites = usePrivateSites();
  let offset = 0;
  return (
    <>
      {splitCardBodyUrls(text, undefined, privateSites).map((part) => {
        const at = offset;
        offset += part.value.length;
        if (part.type === "text") return <KeyedText key={at} text={part.value} />;
        return (
          <a
            key={at}
            href={part.value}
            data-thread-address=""
            onClick={(event) => {
              event.preventDefault();
              if (!event.nativeEvent.isTrusted) return;
              void window.infinitary.app.openExternal(part.value).catch(() => {});
            }}
            // A middle press fires auxclick, never click; left to the browser it would reach the
            // window-open handler, which opens only github.com (#1623).
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              if (!event.nativeEvent.isTrusted) return;
              void window.infinitary.app.openExternal(part.value).catch(() => {});
            }}
            style={{
              color: "var(--accent)",
              textDecoration: "underline",
              textUnderlineOffset: 2,
              overflowWrap: "anywhere",
            }}
          >
            {part.value}
          </a>
        );
      })}
    </>
  );
}

/** The collapsed preview is itself a button, so only the open thread can contain links. */
export function ThreadWords({ text, preview = false }: { text: string; preview?: boolean }) {
  const words = (value: string, at: number) =>
    preview ? value : <LinkedText key={at} text={value} />;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(/(?<!`)`[^`\r\n]+`(?!`)/g)) {
    if (start < match.index) parts.push(words(text.slice(start, match.index), start));
    parts.push(
      <code key={match.index} style={{ fontFamily: "var(--font-mono)" }}>
        {words(match[0].slice(1, -1), match.index + 1)}
      </code>,
    );
    start = match.index + match[0].length;
  }
  if (start < text.length) parts.push(words(text.slice(start), start));
  return parts;
}
