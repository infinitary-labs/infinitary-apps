import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CARD_FILE_PIECE_BYTES, type CardFilePiece } from "@shared/cardFiles";
import { expect, it } from "vitest";
import { FileViews } from "./fileViews";
import { bytesHash } from "./frameMounts";

// The captain chose a Save-only viewer for an attachment the viewer cannot draw.
it("returns Save-only metadata only after verifying an offered archive", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inf-file-view-archive-"));
  try {
    const original = await readFile("tests/fixtures/forge/measurement.zip");
    const sha256 = createHash("sha256").update(original).digest("hex");
    let bytes = original;
    let offered = true;
    const views = new FileViews(
      async () => {
        throw new Error("No card file");
      },
      () => ({ "viewer/view.mjs": bytesHash(Buffer.from("viewer")) }),
      undefined,
      undefined,
      join(dir, "staged"),
      async (_id, offset) => ({
        name: "measurement.zip",
        bytes: original.length,
        sha256,
        offset,
        data: bytes.subarray(offset, offset + CARD_FILE_PIECE_BYTES).toString("base64"),
      }),
      async () => offered,
    );
    expect(await views.openAttachment("attachment")).toEqual({
      saveOnly: true,
      name: "measurement.zip",
      bytes: original.length,
      reason: "not-viewable",
    });
    expect(await readdir(join(dir, "staged"))).toEqual([]);
    offered = false;
    expect(await views.openAttachment("attachment")).toEqual({ refused: "unreadable" });
    offered = true;
    bytes = Buffer.from(original);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(await views.openAttachment("attachment")).toEqual({ refused: "unreadable" });
    expect(await readdir(join(dir, "staged"))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// The captain asked that a panel open only the verified task attachment.
it("refuses a changed kept copy and serves the checked copy after the source changes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inf-file-view-"));
  try {
    const original = await readFile("tests/fixtures/pdf/boiler-service-report.pdf");
    const source = join(dir, "report.pdf");
    const sha256 = createHash("sha256").update(original).digest("hex");
    const read = async (_card: string, _file: string, offset: number): Promise<CardFilePiece> => {
      const bytes = await readFile(source);
      return {
        name: "report.pdf",
        bytes: original.length,
        sha256,
        offset,
        data: bytes.subarray(offset, offset + CARD_FILE_PIECE_BYTES).toString("base64"),
      };
    };
    let removeBeforeCheck = false;
    const views = new FileViews(
      read,
      () => ({ "viewer/view.mjs": bytesHash(Buffer.from("viewer")) }),
      undefined,
      undefined,
      join(dir, "staged"),
      (_id, offset) => read("card", "file", offset),
      async () => {
        if (removeBeforeCheck) await rm(source);
        try {
          return (await stat(source)).isFile();
        } catch {
          return false;
        }
      },
    );
    const changed = Buffer.from(original);
    const last = changed[changed.length - 1];
    if (last === undefined) throw new Error("The report fixture is empty");
    changed[changed.length - 1] = last ^ 1;
    await writeFile(source, changed);
    expect(await views.openAttachment("attachment")).toEqual({ refused: "unreadable" });
    await writeFile(source, original);
    const result = await views.openAttachment("attachment");
    expect(result).toMatchObject({ kind: "pdf", name: "report.pdf" });
    if ("refused" in result || "saveOnly" in result)
      throw new Error("The verified report did not open");
    await writeFile(source, changed);
    const [folder] = await readdir(join(dir, "staged"));
    if (!folder) throw new Error("The verified copy was not kept");
    const staged = join(dir, "staged", folder, "file");
    expect((await stat(staged)).mode & 0o777).toBe(0o600);
    expect((await readFile(staged)).equals(original)).toBe(true);
    expect(Buffer.from(await views.pdfPiece(result.id, 0), "base64").equals(original)).toBe(true);
    await views.close(result.id);
    expect(await readdir(join(dir, "staged"))).toEqual([]);
    await writeFile(source, original);
    removeBeforeCheck = true;
    expect(await views.openAttachment("attachment")).toEqual({ refused: "unreadable" });
    expect(await readdir(join(dir, "staged"))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
