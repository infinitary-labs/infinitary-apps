import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import type { SentFileRead, SentPictureOwner } from "@shared/attachments";
import { CARD_FILE_PIECE_BYTES } from "@shared/cardFiles";
import { attachmentPath } from "./attachments";
import { overflowCopyPath } from "./overflow";
import type { AppDatabase } from "./storage/db";
import { type SentFileCopy, sentFileCopy } from "./storage/sentFiles";

/**
 * One piece of a sent file's kept copy (docs/composer.md, "Files you sent"). The reference comes from the
 * record itself, so a view names only a file the captain sent and never learns where it is.
 */

/**
 * The copy's place under the folder that holds its kind, found by name: a
 * moved home keeps the folders and not the absolute path a record saved, and a
 * path that points anywhere else reads nothing.
 */
function copyPath(copy: SentFileCopy): string {
  const [folder = "", name = ""] = copy.path.split(/[\\/]/).slice(-2);
  return copy.kind === "text"
    ? overflowCopyPath(name)
    : attachmentPath({ file: `${folder}/${name}` });
}

async function digestOf(handle: FileHandle): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

/**
 * File `number` (from 1) of what `owner` sent, from `offset`. The first piece
 * checks the whole copy against the digest recorded when it was kept; later
 * pieces check its size, and the reader checks the whole against `sha256`.
 */
export async function readSentFile(
  db: AppDatabase,
  owner: SentPictureOwner,
  number: number,
  offset: number,
): Promise<SentFileRead> {
  const copy = sentFileCopy(db, owner, number);
  // i18n-exempt: a view asks only for a row the home marked as opening
  if (!copy) throw new Error("No file was sent there.");
  if (copy.kind === "reference") return { state: "reference" };
  let handle: FileHandle;
  try {
    handle = await open(copyPath(copy), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (caught) {
    const { code } = caught as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "gone" };
    if (code === "ELOOP") return { state: "changed" };
    throw caught;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== copy.bytes) return { state: "changed" };
    // i18n-exempt: as above
    if (offset > copy.bytes) throw new Error("That piece is past the end of the file.");
    if (offset === 0 && (await digestOf(handle)) !== copy.sha256) return { state: "changed" };
    const piece = Buffer.alloc(Math.min(CARD_FILE_PIECE_BYTES, copy.bytes - offset));
    let filled = 0;
    while (filled < piece.length) {
      const read = await handle.read(piece, filled, piece.length - filled, offset + filled);
      if (read.bytesRead === 0) return { state: "changed" };
      filled += read.bytesRead;
    }
    const { name, bytes, sha256 } = copy;
    return { state: "ready", name, bytes, sha256, offset, data: piece.toString("base64") };
  } finally {
    await handle.close();
  }
}
