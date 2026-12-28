import type { Message } from "@earendil-works/pi-ai";

/** The extra room a four-character estimate misses when user words take more than one UTF-8 byte. */
export function multibyteUserRoom(message: Message | undefined): number {
  if (message?.role !== "user") return 0;
  const excess = (text: string) => Buffer.byteLength(text) - text.length;
  const content = message.content;
  const bytes =
    typeof content === "string"
      ? excess(content)
      : content.reduce((sum, block) => sum + (block.type === "text" ? excess(block.text) : 0), 0);
  return Math.ceil(bytes / 4);
}
