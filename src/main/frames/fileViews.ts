import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { stageWhole } from "@core/files/stageWhole";
import { CARD_FILE_PIECE_BYTES, type CardFilePiece } from "@shared/cardFiles";
import {
  type AttachmentViewAnswer,
  FILE_VIEW_FILE_PATH,
  FILE_VIEWER_ENTRY,
  FILE_VIEWER_LIB_DIR,
  type FileView,
  type FileViewAnswer,
  fileViewFileUrl,
  fileViewUrl,
} from "@shared/fileViewer";
import { fileViewerCsp } from "@shared/plugins/containment";
import { scriptSafeJson } from "@shared/plugins/frameDocument";
import { type FrameLibPins, frameLibUrl } from "@shared/plugins/frameLib";
import {
  VIEWABLE_HEAD_BYTES,
  type ViewableKind,
  viewableType,
  withinViewLimit,
} from "@shared/viewableFiles";
import { type ServedFrameDocument, scriptHash, servedDocument } from "./frameMounts";
import { mediaResponse } from "./mediaResponse";

/**
 * The window's side of the app's own file viewer (docs/live-prototype-security.md,
 * "The file viewer's frame"): a press of View on a card file's row, or of a
 * panel page's Show on a file its server kept, opens one view - a host of its
 * own under the frame scheme, `app-frame://view-<id>/` - and Close forgets it.
 * Every byte comes through the core a piece at a time, as a Save reads it -
 * `inf:cards:file` for a card's file, `inf:plugins:kept-file` for a panel's -
 * whether the kept copy is on this computer or another; nothing here reads a
 * path.
 *
 * The first piece decides: its first bytes must still say a kind the viewer
 * shows (`viewableType`), whatever the card recorded, within the viewer's
 * limit. Otherwise a card file's row keeps Save alone and the window says
 * why, and a panel's kept file opens nothing: its page's `files.show` answers false.
 * An offered task attachment instead opens a Save-only state after whole-file verification.
 */

/** Reads one piece of a card's file, as `inf:cards:file` answers it. */
export type ReadCardFilePiece = (
  cardId: string,
  fileId: string,
  offset: number,
) => Promise<CardFilePiece>;

/** Reads one piece of a file a panel kept, as `inf:plugins:kept-file` answers it. */
export type ReadKeptFilePiece = (
  panelId: string,
  fileId: string,
  offset: number,
) => Promise<CardFilePiece>;

/** At most this many views are open at once; the window shows one, and the oldest goes first. */
const MAX_VIEWS = 4;

/**
 * Pieces kept per view, newest last: a player asks the same start of a file
 * again as it seeks, and a copy on another computer is set aside afresh each
 * time its first piece is asked.
 */
const KEPT_PIECES = 8;

type OpenView = FileView & {
  /** Reads a piece of the file it shows, wherever that file is kept. */
  read: (offset: number) => Promise<CardFilePiece>;
  sha256: string;
  document: ServedFrameDocument;
  pieces: Map<number, Uint8Array>;
  cleanup?: () => Promise<void>;
};

/** The viewer's own document: its policy, its import map, its one module, and what it shows as data. */
export function buildFileViewerDocument(
  view: { id: string; kind: ViewableKind; type: string; bytes: number },
  pins: FrameLibPins,
): ServedFrameDocument {
  const integrity: Record<string, string> = {};
  for (const [file, pin] of Object.entries(pins)) {
    if (file.startsWith(`${FILE_VIEWER_LIB_DIR}/`)) integrity[frameLibUrl(file)] = pin;
  }
  const entry = pins[FILE_VIEWER_ENTRY];
  if (!entry) throw new Error("this build has no file viewer");
  const importMap = scriptSafeJson({ imports: {}, integrity });
  const fileUrl = fileViewFileUrl(view.id);
  const csp = fileViewerCsp(scriptHash(importMap), view.kind, fileUrl);
  const config = scriptSafeJson({
    kind: view.kind,
    type: view.type,
    bytes: view.bytes,
    file: view.kind === "pdf" ? null : fileUrl,
  });
  const body = [
    "<!doctype html>",
    "<html>",
    "<head>",
    `<meta http-equiv="Content-Security-Policy" content="${csp.replaceAll('"', "&quot;")}">`,
    '<meta charset="utf-8">',
    `<script type="importmap">${importMap}</script>`,
    `<script type="application/json" id="inf-view-config">${config}</script>`,
    `<script type="module" src="${frameLibUrl(FILE_VIEWER_ENTRY)}" integrity="${entry}"></script>`,
    "</head>",
    "<body></body>",
    "</html>",
  ].join("\n");
  return { body, csp };
}

/**
 * A window's views: each byte is read as a Save reads it, through the core
 * this window talks to, and drawn only with the viewer this build pinned.
 */
export function windowFileViews(
  core: {
    dispatch(
      channel: "inf:cards:file" | "inf:plugins:kept-file",
      args: [string, string, number],
    ): Promise<CardFilePiece>;
    dispatch(channel: "inf:tasks:attachment-piece", args: [string, number]): Promise<CardFilePiece>;
    dispatch(channel: "inf:tasks:attachment-check", args: [string]): Promise<boolean>;
  },
  pins: FrameLibPins | undefined,
  stagingDir: string,
): FileViews {
  return new FileViews(
    (cardId, fileId, offset) => core.dispatch("inf:cards:file", [cardId, fileId, offset]),
    () => pins,
    undefined,
    (panelId, fileId, offset) => core.dispatch("inf:plugins:kept-file", [panelId, fileId, offset]),
    stagingDir,
    (id, offset) => core.dispatch("inf:tasks:attachment-piece", [id, offset]),
    (id) => core.dispatch("inf:tasks:attachment-check", [id]),
  );
}

export class FileViews {
  private readonly views = new Map<string, OpenView>();

  constructor(
    private readonly read: ReadCardFilePiece,
    private readonly pins: () => FrameLibPins | undefined,
    private readonly mint: () => string = () => randomBytes(16).toString("hex"),
    private readonly readKept?: ReadKeptFilePiece,
    private readonly stagingDir?: string,
    private readonly readAttachment?: (id: string, offset: number) => Promise<CardFilePiece>,
    private readonly checkAttachment?: (id: string) => Promise<boolean>,
  ) {}

  /**
   * Opens a view of a card's file, judged by its own first bytes: the view,
   * or why it will not draw.
   */
  open(cardId: string, fileId: string): Promise<FileViewAnswer> {
    return this.openFrom((offset) => this.read(cardId, fileId, offset));
  }

  /**
   * Opens a view of a file a panel's server kept, judged the same way: only
   * a file of that panel's own, which the core alone answers.
   */
  openKept(panelId: string, fileId: string): Promise<FileViewAnswer> {
    const readKept = this.readKept;
    if (!readKept) return Promise.resolve({ refused: "unreadable" });
    return this.openFrom((offset) => readKept(panelId, fileId, offset));
  }

  openAttachment(id: string): Promise<AttachmentViewAnswer> {
    const readAttachment = this.readAttachment;
    const checkAttachment = this.checkAttachment;
    if (!readAttachment || !checkAttachment) return Promise.resolve({ refused: "unreadable" });
    return this.openVerifiedFrom(
      (offset) => readAttachment(id, offset),
      () => checkAttachment(id),
    );
  }

  private async openVerifiedFrom(
    readSource: (offset: number) => Promise<CardFilePiece>,
    confirm: () => Promise<boolean>,
  ): Promise<AttachmentViewAnswer> {
    if (!this.stagingDir) return { refused: "unreadable" };
    let folder: string | undefined;
    try {
      const first = await readSource(0);
      const type = viewableType(Buffer.from(first.data, "base64").subarray(0, VIEWABLE_HEAD_BYTES));
      const reason = !type
        ? "not-viewable"
        : !withinViewLimit(type.kind, first.bytes)
          ? "too-large"
          : undefined;
      await mkdir(this.stagingDir, { recursive: true, mode: 0o700 });
      folder = await mkdtemp(join(this.stagingDir, `view-${process.pid}-`));
      const path = join(folder, "file");
      await stageWhole({
        path,
        first,
        read: readSource,
        name: first.name,
      });
      const current = await readSource(0);
      if (
        current.name !== first.name ||
        current.bytes !== first.bytes ||
        current.sha256 !== first.sha256
      ) {
        await rm(folder, { recursive: true, force: true });
        return { refused: "unreadable" };
      }
      if (reason) {
        if (!(await confirm())) {
          await rm(folder, { recursive: true, force: true });
          return { refused: "unreadable" };
        }
        await rm(folder, { recursive: true, force: true });
        return { saveOnly: true, name: first.name, bytes: first.bytes, reason };
      }
      const viewFolder = folder;
      const cleanup = () => rm(viewFolder, { recursive: true, force: true });
      const read = async (offset: number): Promise<CardFilePiece> => {
        const handle = await open(path, "r");
        try {
          const data = Buffer.alloc(Math.min(CARD_FILE_PIECE_BYTES, first.bytes - offset));
          const { bytesRead } = await handle.read(data, 0, data.length, offset);
          return { ...first, offset, data: data.subarray(0, bytesRead).toString("base64") };
        } finally {
          await handle.close();
        }
      };
      const result = await this.openFrom(read, cleanup, confirm);
      if ("refused" in result) await cleanup();
      return result;
    } catch {
      if (folder) await rm(folder, { recursive: true, force: true });
      return { refused: "unreadable" };
    }
  }

  private async openFrom(
    read: (offset: number) => Promise<CardFilePiece>,
    cleanup?: () => Promise<void>,
    confirm?: () => Promise<boolean>,
  ): Promise<FileViewAnswer> {
    let first: CardFilePiece;
    try {
      first = await read(0);
    } catch {
      return { refused: "unreadable" };
    }
    const data = Buffer.from(first.data, "base64");
    const type = viewableType(data.subarray(0, VIEWABLE_HEAD_BYTES));
    if (!type) return { refused: "not-viewable" };
    if (!withinViewLimit(type.kind, first.bytes)) return { refused: "too-large" };
    const pins = this.pins();
    if (!pins) return { refused: "unreadable" };
    const id = this.mint();
    const view = { id, kind: type.kind, type: type.type, bytes: first.bytes };
    const opened: OpenView = {
      ...view,
      url: fileViewUrl(id),
      name: first.name,
      read,
      sha256: first.sha256,
      document: buildFileViewerDocument(view, pins),
      pieces: new Map([[0, new Uint8Array(data)]]),
      ...(cleanup ? { cleanup } : {}),
    };
    if (confirm && !(await confirm())) return { refused: "unreadable" };
    this.views.set(id, opened);
    while (this.views.size > MAX_VIEWS) {
      const oldest = this.views.keys().next().value as string;
      await this.close(oldest);
    }
    return {
      id,
      url: opened.url,
      kind: opened.kind,
      type: opened.type,
      name: opened.name,
      bytes: opened.bytes,
    };
  }

  async close(id: string): Promise<void> {
    const view = this.views.get(id);
    this.views.delete(id);
    await view?.cleanup?.();
  }

  /** The viewer document a view's host answers at its root. */
  document(id: string): ServedFrameDocument | undefined {
    return this.views.get(id)?.document;
  }

  /**
   * A PDF's piece at `offset`, base64, for the window to hand its frame:
   * a PDF's bytes reach its frame only this way, never at an address.
   */
  async pdfPiece(id: string, offset: number): Promise<string> {
    const view = this.views.get(id);
    // i18n-exempt: the window reads a refused piece as the viewer's own "could not be shown"
    if (view?.kind !== "pdf") throw new Error("That view is closed.");
    if (offset % CARD_FILE_PIECE_BYTES !== 0 || offset >= view.bytes)
      // i18n-exempt: as above
      throw new Error("That is not a piece of the file.");
    return Buffer.from(await this.piece(view, offset)).toString("base64");
  }

  /**
   * What a view's host answers below its root: its file at `file`, a byte
   * range at a time, for a recording, a sound or a picture; nothing else.
   */
  async answer(id: string, path: string, range: string | null, method: string): Promise<Response> {
    const view = this.views.get(id);
    if (!view) return new Response(null, { status: 404 });
    if (path === "") return servedDocument(view.document);
    if (path !== FILE_VIEW_FILE_PATH || view.kind === "pdf")
      return new Response(null, { status: 404 });
    if (method !== "GET") return new Response(null, { status: 405 });
    // Every range is answered whole, to its own end: Chromium's player reads
    // no Content-Range outside http and https, so on this scheme it takes an
    // answer's length as the rest of the file. An open-ended first ask
    // (bytes=0-) answered with one piece made the player end there, a few
    // seconds in. The stream below still reads a piece only as the player
    // takes the bytes, so a paused or seeking player reads no further.
    try {
      return await mediaResponse(range, view.bytes, view.type, async ({ start, end }) => {
        // One piece per pull, so a picture asked whole (an img sends no
        // range) is never held whole here. The answer's first piece is read
        // before answering, so one that fails the copy's check is refused
        // with a 404; a later piece that fails ends the stream, so no byte of
        // another copy goes out.
        let at = start;
        const next = async (): Promise<Uint8Array> => {
          const base = at - (at % CARD_FILE_PIECE_BYTES);
          const piece = await this.piece(view, base);
          const from = at - base;
          const to = Math.min(piece.byteLength, end - base + 1);
          if (to <= from) throw new Error("a short piece of a card file");
          at = base + to;
          return piece.subarray(from, to);
        };
        const first = await next();
        if (at > end) return first as BodyInit;
        return new ReadableStream<Uint8Array>({
          start: (controller) => controller.enqueue(first),
          pull: async (controller) => {
            controller.enqueue(await next());
            if (at > end) controller.close();
          },
        });
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  }

  /** One aligned piece of a view's file, kept while the view plays it. */
  private async piece(view: OpenView, offset: number): Promise<Uint8Array> {
    const kept = view.pieces.get(offset);
    if (kept) {
      view.pieces.delete(offset);
      view.pieces.set(offset, kept);
      return kept;
    }
    const answer = await view.read(offset);
    // A copy changed under the view is not the file the captain opened.
    if (answer.sha256 !== view.sha256 || answer.bytes !== view.bytes || answer.offset !== offset)
      throw new Error("a card file changed under its view");
    const data = new Uint8Array(Buffer.from(answer.data, "base64"));
    if (data.byteLength === 0 || data.byteLength > CARD_FILE_PIECE_BYTES)
      throw new Error("a piece of the wrong size");
    view.pieces.set(offset, data);
    // Piece 0 stays for the view's life: a copy on another computer sets its
    // whole file aside again whenever offset 0 is asked, and Replay asks it.
    for (const kept of view.pieces.keys()) {
      if (view.pieces.size <= KEPT_PIECES) break;
      if (kept !== 0) view.pieces.delete(kept);
    }
    return data;
  }
}
