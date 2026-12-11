import { constants } from "node:fs";
import { mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { inflateSync } from "node:zlib";
import type { SessionImage } from "../session/session";

/**
 * The files `generate_image` reads and writes on the crewmate's own computer
 * (docs/image-generation.md): a reference picture is read, and the made
 * picture written, only inside the crewmate's working copy or task folder,
 * and the picture never replaces a file.
 */

/** The most reference pictures one call sends. */
export const MAX_REFERENCES = 5;
/** The largest reference picture: OpenAI takes at most 50 MB of input in one request. */
export const MAX_REFERENCE_BYTES = 50 * 1024 * 1024;

/** Why a path was refused, in fixed words the crewmate reads. */
// i18n-exempt: served to a crewmate model
export const PATH_WORDS = {
  outside: "is outside your working copy and task folder",
  exists: "already exists; name a new file",
  notPng: "must end in .png",
  missing: "could not be read",
  notPicture: "is not a PNG, JPEG or WebP picture",
  tooLarge: `is larger than ${MAX_REFERENCE_BYTES / 1024 / 1024} MB`,
} as const;
export type PathProblem = keyof typeof PATH_WORDS;

/** Whether `inner` is `outer` or inside it. */
function within(outer: string, inner: string): boolean {
  const rel = relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
}

/**
 * Where a path really leads: the real path of its nearest part that exists,
 * with the parts that do not exist yet after it, so a link never leads out.
 */
async function realPlace(path: string): Promise<string> {
  let existing = path;
  for (;;) {
    try {
      return resolve(await realpath(existing), relative(existing, path));
    } catch {
      const up = dirname(existing);
      if (up === existing) return path;
      existing = up;
    }
  }
}

async function realRoots(roots: readonly string[]): Promise<string[]> {
  return Promise.all(roots.map((root) => realpath(root).catch(() => resolve(root))));
}

/** A path the crewmate named, resolved from its working copy, or why it is refused. */
export async function placeOf(
  named: string,
  cwd: string,
  roots: readonly string[],
): Promise<{ path: string } | { problem: PathProblem }> {
  const path = resolve(cwd, named);
  const real = await realPlace(path);
  if (!(await realRoots(roots)).some((root) => within(root, real))) return { problem: "outside" };
  return { path: real };
}

/** Where the made picture goes, checked before anything is sent. */
export async function pictureTarget(
  named: string,
  cwd: string,
  roots: readonly string[],
): Promise<{ path: string } | { problem: PathProblem }> {
  if (!/\.png$/i.test(named.trim())) return { problem: "notPng" };
  const place = await placeOf(named.trim(), cwd, roots);
  if ("problem" in place) return place;
  const there = await stat(place.path).then(
    () => true,
    () => false,
  );
  return there ? { problem: "exists" } : place;
}

/** The picture's kind from its first bytes. */
export function pictureType(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e)
    return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF" &&
    Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return undefined;
}

/** One reference picture, read from inside the working copy or task folder. */
export async function readReference(
  named: string,
  cwd: string,
  roots: readonly string[],
): Promise<{ image: SessionImage } | { problem: PathProblem }> {
  const place = await placeOf(named.trim(), cwd, roots);
  if ("problem" in place) return place;
  let bytes: Buffer;
  try {
    const real = await realpath(place.path);
    if (!(await realRoots(roots)).some((root) => within(root, real))) return { problem: "outside" };
    if ((await stat(real)).size > MAX_REFERENCE_BYTES) return { problem: "tooLarge" };
    bytes = await readFile(real);
  } catch {
    return { problem: "missing" };
  }
  const mimeType = pictureType(bytes);
  if (!mimeType) return { problem: "notPicture" };
  return { image: { mimeType, data: bytes.toString("base64") } };
}

/** Writes the picture as a new file; false when a file appeared there meanwhile. */
export async function writeNewFile(path: string, bytes: Uint8Array): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true });
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    // O_EXCL: the write fails rather than replace a file made since the check.
    handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  } catch {
    return false;
  }
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  return true;
}

/** A PNG's size, and whether any pixel is less than fully opaque. */
export type PngFacts = { width: number; height: number; transparent: boolean };

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Reads a PNG's header and, for the 8-bit non-interlaced pictures the
 * image model returns, every pixel's alpha. A picture with no alpha
 * channel and no transparency chunk is opaque; any other layout it cannot
 * decode reads as transparent only when it carries alpha at all.
 */
export function pngFacts(bytes: Uint8Array): PngFacts | undefined {
  const png = Buffer.from(bytes);
  if (pictureType(png) !== "image/png" || png.length < 33) return undefined;
  if (png.toString("latin1", 12, 16) !== "IHDR") return undefined;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const depth = png[24] ?? 0;
  const color = png[25] ?? 0;
  const interlace = png[28] ?? 0;
  const parts: Buffer[] = [];
  let tRNS = false;
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    if (type === "tRNS") tRNS = true;
    if (type === "IEND") break;
    at += 12 + length;
  }
  const hasAlpha = color === 4 || color === 6;
  if (!hasAlpha) return { width, height, transparent: tRNS };
  if (depth !== 8 || interlace !== 0) return { width, height, transparent: true };
  const channels = CHANNELS[color] ?? 4;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(parts));
  } catch {
    return undefined;
  }
  const stride = width * channels;
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start] ?? 0;
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? (line[x - channels] ?? 0) : 0;
      const up = previous[x] ?? 0;
      const corner = x >= channels ? (previous[x - channels] ?? 0) : 0;
      const value = line[x] ?? 0;
      if (filter === 1) line[x] = (value + left) & 0xff;
      else if (filter === 2) line[x] = (value + up) & 0xff;
      else if (filter === 3) line[x] = (value + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = left + up - corner;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - corner);
        line[x] = (value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : corner)) & 0xff;
      }
    }
    for (let x = channels - 1; x < stride; x += channels)
      if ((line[x] ?? 255) < 255) return { width, height, transparent: true };
    previous = line;
  }
  return { width, height, transparent: false };
}
