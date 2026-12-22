import { splitCardBodyUrls } from "@shared/linkify";
import { Fragment } from "react";
import { KeyedText } from "./TaskKey";

/**
 * A card thread's words with each address the safe opener takes a link, and
 * every recorded task's key in the rest linked as `KeyedText` links it
 * (INF-7045's plan, part 2). Addresses come first, so a key inside an
 * address never cuts it short. A click or Enter - only the captain's own -
 * opens the address in the default browser through the app's opener, never
 * by the window following the link. `plain` leaves the words between the
 * addresses as written, for a text that names no task here.
 */
export function LinkedText({ text, plain = false }: { text: string; plain?: boolean }) {
  let offset = 0;
  return (
    <>
      {splitCardBodyUrls(text).map((part) => {
        const at = offset;
        offset += part.value.length;
        if (part.type === "text")
          return plain ? (
            <Fragment key={at}>{part.value}</Fragment>
          ) : (
            <KeyedText key={at} text={part.value} />
          );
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
