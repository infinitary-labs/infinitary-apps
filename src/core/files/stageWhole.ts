import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import type { CardFilePiece } from "@shared/cardFiles";

export async function stageWhole(options: {
  path: string;
  first: CardFilePiece;
  read: (offset: number) => Promise<CardFilePiece>;
  name: string;
}): Promise<void> {
  const { path, first, read, name } = options;
  const { bytes, sha256 } = first;
  const handle = await open(path, "wx", 0o600);
  const hash = createHash("sha256");
  let offset = 0;
  try {
    let piece = first;
    for (;;) {
      if (piece.offset !== offset || piece.sha256 !== sha256 || piece.bytes !== bytes)
        throw new Error(`${name} changed while it was saved. Save it again.`);
      const data = Buffer.from(piece.data, "base64");
      if (data.length === 0) break;
      let written = 0;
      while (written < data.length) {
        const result = await handle.write(data, written, data.length - written, offset + written);
        if (result.bytesWritten === 0) throw new Error(`${name} could not be saved.`);
        written += result.bytesWritten;
      }
      hash.update(data);
      offset += data.length;
      if (offset >= bytes) break;
      piece = await read(offset);
    }
    if (offset !== bytes || hash.digest("hex") !== sha256)
      throw new Error(`${name} did not arrive whole. Save it again.`);
    await handle.close();
  } catch (error) {
    await handle.close();
    await rm(path, { force: true });
    throw error;
  }
}
