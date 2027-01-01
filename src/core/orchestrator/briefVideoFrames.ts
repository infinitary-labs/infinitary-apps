import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import type { AttachmentRef } from "@shared/attachments";
import type { TurnImage } from "@shared/cards";
import { keepImages } from "../attachments";
import { keptFilePath } from "../keptFile";
import type { MessageFile } from "../overflow";
import { LOCAL_MACHINE_ID } from "../session/session";
import { FRAMES_PER_SHEET, ffmpegHere, isVideoName, videoFrameSheets } from "../videoFrames";

/**
 * A video to frame: a kept copy handed over whole, or a larger file that
 * stays on the first mate's computer at `path`, which its own line names.
 */
export type VideoFile = { name: string; path: string; stays?: true };

/** How long a start waits for the frames of all its message's videos together. */
const FRAMES_WAIT_MS = 60_000;

/** Why a video's frames do not ride, as its line in the brief says it. */
// i18n-exempt: served to a model, never shown to a person
const NO_FRAMES_WHY = {
  "text-only": "your model is not known to read pictures, and frames are pictures",
  "no-place": "earlier pictures fill its turn",
  "no-ffmpeg": "the first mate's computer has no FFmpeg to read the video",
  unreadable: "FFmpeg could not read it as a video",
  "too-long": "making them took too long, so your start went on without them",
  failed: "making them failed on the first mate's computer",
} as const;

/**
 * The frames of each video the captain attached that ride a crewmate's
 * brief (docs/task-capture.md, "Videos ride as frames"): the sheets fill
 * only the picture places the captain's own pictures leave in the first
 * turn, each kept as the app's copy so a retried first turn carries them
 * too, and one line per video says what the crewmate sees and where the
 * video itself is. Frames are an extra: whatever keeps them from riding,
 * a model `takesFrames` says reads text only included, is that line and
 * never a failed start. Served to a model, so its words are English.
 */
export async function briefVideoFrames(
  files: readonly VideoFile[],
  places: number,
  takesFrames: () => boolean,
  limit: AbortSignal = AbortSignal.timeout(FRAMES_WAIT_MS),
): Promise<{ riding: AttachmentRef[]; images: TurnImage[]; lines: string[] }> {
  const riding: AttachmentRef[] = [];
  const images: TurnImage[] = [];
  const lines: string[] = [];
  let free = Math.max(0, places);
  for (const file of files.filter((candidate) => isVideoName(candidate.name))) {
    // i18n-exempt: served to a model, never shown to a person
    const where = file.stays
      ? "stays on the first mate's computer, as its own line here says"
      : "is in your hand-over folder";
    const made = !takesFrames()
      ? "text-only"
      : free === 0
        ? "no-place"
        : await keptFrames(file, free, limit);
    if (typeof made === "string") {
      // i18n-exempt: served to a model, never shown to a person
      lines.push(
        `No frames of ${file.name} ride with this brief: ${NO_FRAMES_WHY[made]}. The video itself ${where}.`,
      );
      continue;
    }
    riding.push(...made.kept);
    images.push(...made.pictures);
    free -= made.kept.length;
    const taken = made.seconds.join(", ");
    // i18n-exempt: served to a model, never shown to a person
    const pictures =
      made.kept.length === 1 ? "1 picture rides" : `${made.kept.length} pictures ride`;
    // i18n-exempt: served to a model, never shown to a person
    lines.push(
      `Frames of ${file.name} (${made.durationSeconds.toFixed(1)} s long): ${pictures} with this brief, ${FRAMES_PER_SHEET} frames to a picture, read left to right then top to bottom, taken at ${taken} seconds. They sample the video; the video itself, every moment at full size, ${where}.`,
    );
  }
  return { riding, images, lines };
}

/** One video's sheets, made and kept as the app's copies, or why there are none. */
async function keptFrames(file: VideoFile, places: number, limit: AbortSignal) {
  try {
    const frames = await videoFrameSheets(file.path, places, limit);
    if (!frames.ok) return frames.reason;
    const pictures = frames.sheets.map((sheet, index) => ({
      ...sheet.image,
      // i18n-exempt: a picture's file name, served to a model
      name: `${file.name.slice(0, 80)} frames ${index + 1}.jpg`,
    }));
    return {
      kept: keepImages(randomUUID(), pictures),
      pictures,
      durationSeconds: frames.durationSeconds,
      seconds: frames.sheets.flatMap((sheet) => sheet.seconds),
    };
  } catch (caught) {
    console.warn("[crew] a video's frames could not be made:", caught);
    return "failed";
  }
}

type ReferencedFile = Extract<MessageFile, { kind: "reference" }>;

/** Whether a file is still there at the size its message recorded. */
async function stillThere(file: MessageFile): Promise<boolean> {
  const found = await stat(keptFilePath(file)).catch(() => undefined);
  return found?.size === file.bytes;
}

/**
 * Whether a video too large to keep a copy of is framed where it stays: only
 * on the first mate's computer, which alone makes the frames, and while it is
 * still the size its message recorded.
 */
export async function framedInPlace(file: ReferencedFile): Promise<boolean> {
  return file.computerId === LOCAL_MACHINE_ID && isVideoName(file.name) && (await stillThere(file));
}

/**
 * Whether frames of any of these files could ride a brief: a video the first
 * mate's computer still holds, and an FFmpeg there to read it. A video FFmpeg
 * then refuses is found only as its frames are made.
 */
export async function framesCanRide(files: readonly MessageFile[]): Promise<boolean> {
  const held = files.map((file) => {
    if (file.kind === "text" || !isVideoName(file.name)) return false;
    return file.kind === "reference" ? framedInPlace(file) : stillThere(file);
  });
  return (await Promise.all(held)).includes(true) && (await ffmpegHere()) !== undefined;
}

/** The line for each referenced video on another computer, whose frames no brief can read. */
export function framesElsewhereLines(refs: readonly ReferencedFile[]): string[] {
  return refs
    .filter((file) => isVideoName(file.name) && file.computerId !== LOCAL_MACHINE_ID)
    .map(
      (file) =>
        // i18n-exempt: served to a model, never shown to a person
        `No frames of ${file.name} ride with this brief: it stays on ${file.computer}, and frames are made only from a video on the first mate's computer. Copy it as its own line here says, then take frames from it yourself if you need them.`,
    );
}
