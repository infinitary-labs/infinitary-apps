import { splitCardBodyUrls } from "@shared/linkify";
import { splitLocalPaths } from "@shared/localPaths";
import type { CSSProperties } from "react";
import { revealPath, useLocalPaths } from "./localPaths";
import { KeyedText } from "./TaskKey";

const LINK_LOOK: CSSProperties = {
  color: "var(--accent)",
  textDecoration: "underline",
  textUnderlineOffset: 2,
  overflowWrap: "anywhere",
};

const PATH_LOOK: CSSProperties = {
  ...LINK_LOOK,
  display: "inline",
  padding: 0,
  border: 0,
  background: "none",
  font: "inherit",
  textAlign: "start",
  cursor: "pointer",
};

/**
 * A card thread's words with each address the safe opener takes a link, and
 * every recorded task's key in the rest linked as `KeyedText` links it
 * (INF-7045's plan, part 2). Addresses come first, so a key inside an
 * address never cuts it short. A click or Enter - only the captain's own -
 * opens the address in the default browser through the app's opener, never
 * by the window following the link.
 *
 * A path that names an item on this computer links too (`useLocalPaths`):
 * a click or Enter shows it selected in its folder, in the system's file
 * browser, and never opens it.
 */
export function LinkedText({ text }: { text: string }) {
  const paths = useLocalPaths(text);
  let offset = 0;
  return (
    <>
      {splitCardBodyUrls(text).flatMap((part) => {
        if (part.type === "url") {
          const at = offset;
          offset += part.value.length;
          return [
            <a
              key={at}
              href={part.value}
              data-thread-address=""
              onClick={(event) => {
                event.preventDefault();
                if (!event.nativeEvent.isTrusted) return;
                void window.infinitary.app.openExternal(part.value).catch(() => {});
              }}
              style={LINK_LOOK}
            >
              {part.value}
            </a>,
          ];
        }
        return splitLocalPaths(part.value, paths).map((piece) => {
          const at = offset;
          offset += piece.value.length;
          if (piece.type === "text") return <KeyedText key={at} text={piece.value} />;
          return (
            <button
              key={at}
              type="button"
              data-thread-path=""
              onClick={(event) => {
                if (event.nativeEvent.isTrusted) revealPath(piece.value);
              }}
              style={PATH_LOOK}
            >
              {piece.value}
            </button>
          );
        });
      })}
    </>
  );
}
