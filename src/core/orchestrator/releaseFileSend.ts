import { createReadStream, lstatSync } from "node:fs";
import { PassThrough, pipeline, Readable } from "node:stream";
import {
  type ApiRoute,
  type ForgeApi,
  type ForgeApiResponse,
  ForgeError,
  type LocatedReleaseFile,
  type ReleaseUpload,
} from "../forge";
import { progressCounter } from "../session/requestLimit";

/** Thrown before a release file is sent, so an ask records it as nothing sent. */
const FILE_CHANGED_BEFORE_SEND =
  // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
  "The file changed before it was sent.";

/** A file replaced after it was checked is not sent. This runs before the request. */
function fileUnchanged(located: LocatedReleaseFile): void {
  const stat = lstatSync(located.path, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== located.size) {
    throw new ForgeError("refused", FILE_CHANGED_BEFORE_SEND, true);
  }
}

/** Stream the file. The size is read again so a replaced file is not sent. */
export async function sendReleaseFile(
  api: ForgeApi,
  route: ApiRoute,
  located: LocatedReleaseFile,
): Promise<ForgeApiResponse> {
  if (!api.upload) throw new ForgeError("refused", "This host does not take a release file.");
  fileUnchanged(located);
  const source =
    located.size === 0
      ? Readable.from([])
      : createReadStream(located.path, { start: 0, end: located.size - 1 });
  // Bytes read for the upload are a crewmate request's progress at the
  // home's limit, whichever host takes them.
  const counted = progressCounter();
  const file: ReleaseUpload = {
    // pipeline carries a read error on to the upload.
    stream: pipeline(
      source,
      new PassThrough({
        transform(chunk, _encoding, done) {
          counted();
          done(null, chunk);
        },
      }),
      () => undefined,
    ),
    size: located.size,
    contentType: located.contentType,
    filename: located.filename,
  };
  try {
    return await api.upload(route, file);
  } finally {
    // The answer waits for the file itself to close, not only the stream it feeds.
    await Promise.all([closed(file.stream), closed(source)]);
  }
}

/**
 * Destroy a release file's stream and wait until it has closed. A stream the
 * host refused before reading (a missing release, a refused sign-in) may still
 * have its open queued; the upload's answer is already decided, so a late open
 * error is dropped rather than left with no listener (INF-773, INF-777).
 */
function closed(stream: Readable): Promise<void> {
  stream.on("error", () => {});
  if (stream.closed) return Promise.resolve();
  return new Promise((resolve) => {
    stream.once("close", () => resolve());
    stream.destroy();
  });
}
