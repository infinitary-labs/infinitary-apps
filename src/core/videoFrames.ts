import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { hostEnv } from "./hostEnv";
import { hostPlatform } from "./platform";
import { programOnSearchPathLater } from "./userBin";

/**
 * Frames of a video the captain attached, for a model that takes pictures
 * but not video (docs/task-capture.md, "Videos ride as frames"). The Codex
 * backend refuses OpenAI's native `video_read` tool ("Unsupported tool type:
 * video_read", measured December 2026), so no Codex model can be handed the
 * video itself; evenly spaced frames, laid out four to a sheet, ride the
 * brief as pictures instead. The decoder is the person's own FFmpeg on the
 * host search path: Infinitary ships none, as it ships no Codex CLI.
 */

/** The file endings read as a video: the containers FFmpeg opens and people send. */
export const VIDEO_EXTENSIONS: readonly string[] = [".mp4", ".m4v", ".mov", ".webm", ".mkv"];

export function isVideoName(name: string): boolean {
  return VIDEO_EXTENSIONS.includes(extname(name).toLowerCase());
}

/** Frames on one sheet, read left to right, top to bottom. */
export const FRAMES_PER_SHEET = 4;
const TILE_COLUMNS = 2;
/** A frame's longest side on its sheet, so a 2x2 sheet stays within the 2048 px a provider keeps. */
const TILE_LONG_SIDE = 960;

export type FrameSheet = {
  image: { mimeType: "image/jpeg"; data: string };
  /** Where each frame on the sheet was taken, in seconds from the start. */
  seconds: number[];
};

export type VideoFrames =
  | { ok: true; durationSeconds: number; sheets: FrameSheet[] }
  | { ok: false; reason: "no-ffmpeg" | "unreadable" | "too-long" };

/** The person's own FFmpeg on the host search path, if there is one. */
export function ffmpegHere(): Promise<string | undefined> {
  return programOnSearchPathLater("ffmpeg", hostEnv(), hostPlatform());
}

/** Thrown when the wait for a message's frames runs out. */
class TookTooLong extends Error {}

/**
 * One FFmpeg run and what it said. A file it refuses is its exit code; a
 * program that could not be run at all rejects. Node throws for some of
 * those before any callback - `EINVAL` for a `.cmd` or `.bat` on Windows -
 * which the promise turns into the same rejection.
 */
function run(
  ffmpeg: string,
  args: readonly string[],
  limit: AbortSignal,
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (limit.aborted) return reject(new TookTooLong());
    execFile(
      ffmpeg,
      ["-hide_banner", "-nostdin", ...args],
      {
        env: hostEnv(),
        maxBuffer: 16 * 1024 * 1024,
        signal: limit,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (error, _stdout, stderr) => {
        if (limit.aborted) reject(new TookTooLong());
        else if (!error) resolve({ code: 0, stderr });
        else if (typeof error.code === "number") resolve({ code: error.code, stderr });
        else reject(error);
      },
    );
  });
}

function seconds(clock: string): number {
  const [h, m, s] = clock.split(":").map(Number);
  return (h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0);
}

/**
 * The video's length: the container's own Duration line, or, for a
 * recording that states none (a browser's WebM often does not), the last
 * time its picture track reaches, read without decoding it.
 */
async function durationOf(
  ffmpeg: string,
  path: string,
  limit: AbortSignal,
): Promise<number | undefined> {
  const header = await run(ffmpeg, ["-i", path], limit);
  if (!/Stream #\S+.*: Video:/.test(header.stderr)) return undefined;
  const stated = /Duration: (\d+:\d{2}:\d{2}(?:\.\d+)?)/.exec(header.stderr)?.[1];
  if (stated && seconds(stated) > 0) return seconds(stated);
  const track = ["-i", path, "-map", "0:v:0", "-c", "copy", "-f", "null", "-"];
  const read = await run(ffmpeg, track, limit);
  const last = [...read.stderr.matchAll(/time=(\d+:\d{2}:\d{2}(?:\.\d+)?)/g)].at(-1)?.[1];
  return last && seconds(last) > 0 ? seconds(last) : undefined;
}

/**
 * The first frame at or past `at`, written to `file`, and the second it was
 * taken. `-ss` before `-i` jumps to the key frame before `at` and decodes
 * only from there, so an hour of video costs about what a minute does; it
 * also starts the frame times again from `at`. Undefined past the last frame.
 */
async function frameAt(
  ffmpeg: string,
  path: string,
  at: number,
  file: string,
  limit: AbortSignal,
): Promise<number | undefined> {
  const longest = (side: string) => `'min(${TILE_LONG_SIDE},${side})'`;
  const scale = `scale=${longest("iw")}:${longest("ih")}:force_original_aspect_ratio=decrease`;
  const made = await run(
    ffmpeg,
    [
      ...["-ss", at.toFixed(6), "-i", path, "-map", "0:v:0", "-frames:v", "1"],
      ...["-vf", `showinfo,${scale},format=rgb24`, file],
    ],
    limit,
  );
  const past = /Parsed_showinfo.*\bpts_time:\s*(-?[\d.]+)/.exec(made.stderr)?.[1];
  return made.code === 0 && past !== undefined ? at + Number(past) : undefined;
}

/**
 * Up to `sheetsAllowed` sheets of frames spread evenly over the video, one
 * sheet for every four seconds of it, so a short video gets about a frame a
 * second and a long one is sampled more thinly. A missing FFmpeg, a file it
 * cannot read and a `limit` that ran out are reasons, not errors; anything
 * else that goes wrong rejects.
 */
export async function videoFrameSheets(
  path: string,
  sheetsAllowed: number,
  limit: AbortSignal,
): Promise<VideoFrames> {
  const ffmpeg = await ffmpegHere();
  if (!ffmpeg) return { ok: false, reason: "no-ffmpeg" };
  const dir = await mkdtemp(join(tmpdir(), "infinitary-frames-"));
  try {
    const durationSeconds = await durationOf(ffmpeg, path, limit);
    if (durationSeconds === undefined) return { ok: false, reason: "unreadable" };
    const sheetCount = Math.max(
      1,
      Math.min(sheetsAllowed, Math.ceil(durationSeconds / FRAMES_PER_SHEET)),
    );
    const slots = sheetCount * FRAMES_PER_SHEET;
    const taken: number[] = [];
    // `tile` reads the frames as one numbered run, so a slot that gives none leaves no gap.
    const take = async (at: number) => {
      const file = join(dir, `frame-${String(taken.length + 1).padStart(2, "0")}.png`);
      const second = await frameAt(ffmpeg, path, at, file, limit);
      if (second !== undefined) taken.push(second);
    };
    for (let slot = 0; slot < slots; slot++) {
      // The middle of the slot's share, so the last one falls inside the
      // video, never at its end where no frame may be left.
      const at = ((slot + 0.5) * durationSeconds) / slots;
      // A recording that writes a frame only when the screen changes can
      // have one frame stand for several slots: it is taken once.
      if (at > (taken.at(-1) ?? -1)) await take(at);
    }
    if (taken.length === 0) await take(0);
    if (taken.length === 0) return { ok: false, reason: "unreadable" };
    const tile = `tile=${TILE_COLUMNS}x${FRAMES_PER_SHEET / TILE_COLUMNS}:padding=8:color=white`;
    const frames = ["-i", join(dir, "frame-%02d.png")];
    const laid = await run(
      ffmpeg,
      [...frames, "-vf", tile, "-q:v", "3", join(dir, "sheet-%02d.jpg")],
      limit,
    );
    const files = (await readdir(dir)).filter((file) => file.startsWith("sheet-")).sort();
    if (laid.code !== 0 || files.length === 0) throw new Error("FFmpeg laid out no sheet.");
    const sheets: FrameSheet[] = [];
    for (const [index, file] of files.entries()) {
      const data = (await readFile(join(dir, file))).toString("base64");
      sheets.push({
        image: { mimeType: "image/jpeg", data },
        seconds: taken
          .slice(index * FRAMES_PER_SHEET, (index + 1) * FRAMES_PER_SHEET)
          .map((second) => Math.round(second * 10) / 10),
      });
    }
    return { ok: true, durationSeconds, sheets };
  } catch (caught) {
    if (caught instanceof TookTooLong) return { ok: false, reason: "too-long" };
    throw caught;
  } finally {
    // Windows refuses while a stopped FFmpeg still holds a file; the frames made stand all the same.
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch((caught) =>
      console.warn("[crew] a video's frames folder was left behind:", caught),
    );
  }
}
