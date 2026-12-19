import type React from "react";
import { readSaid, type SaidBlock, type SaidInline } from "./saidMarks";

/**
 * A crewmate's own words on the Crewmate tab, drawn from the marks
 * `readSaid` reads as React elements, never as HTML. `tail` sits at the very
 * end of the last words - the working caret while the words still stream -
 * so it stays on their last line rather than below a list or a heading.
 */

function inline(parts: SaidInline[]): React.ReactNode[] {
  return parts.map((part, at) => {
    // biome-ignore lint/suspicious/noArrayIndexKey: one text's parts never reorder.
    if (part.kind === "bold") return <strong key={at}>{inline(part.parts)}</strong>;
    // biome-ignore lint/suspicious/noArrayIndexKey: one text's parts never reorder.
    if (part.kind === "code") return <code key={at}>{part.text}</code>;
    return part.text;
  });
}

function drawBlocks(blocks: SaidBlock[], tail: React.ReactNode): React.ReactNode[] {
  return blocks.map((block, at) => {
    const end = at === blocks.length - 1 ? tail : null;
    if (block.kind === "text")
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: one text's blocks never reorder.
        <p key={at}>
          {inline(block.parts)}
          {end}
        </p>
      );
    if (block.kind === "heading")
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: one text's blocks never reorder.
        <p key={at} data-said-heading="">
          {inline(block.parts)}
          {end}
        </p>
      );
    if (block.kind === "code")
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: one text's blocks never reorder.
        <pre key={at}>
          <code>{block.text}</code>
          {end}
        </pre>
      );
    const items = block.items.map((item, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: one text's items never reorder.
      <li key={index}>{drawBlocks(item.blocks, index === block.items.length - 1 ? end : null)}</li>
    ));
    return block.ordered ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: one text's blocks never reorder.
      <ol key={at} start={block.start}>
        {items}
      </ol>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: one text's blocks never reorder.
      <ul key={at}>{items}</ul>
    );
  });
}

export function SaidText({
  text,
  tail = null,
  className,
  ...hooks
}: {
  text: string;
  tail?: React.ReactNode;
  className: string;
} & Record<`data-${string}`, string | undefined>) {
  const blocks = readSaid(text);
  return (
    <div className={className} {...hooks}>
      {blocks.length > 0 ? drawBlocks(blocks, tail) : tail}
    </div>
  );
}
