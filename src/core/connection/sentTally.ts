import type { FrameAbout } from "./outbox";

/** How often the home notes what it wrote to its views (`SentTally.take`). */
export const SENT_TALLY_MS = 60_000;

/**
 * What the home handed its views' outboxes, by what each frame carried, so
 * the note it takes once a minute names a stream that fills a view's link
 * (#1439, where one went unnamed for days). An event names its type, since
 * one channel carries every kind of event. Frames are counted as they are
 * handed over, before the outbox replaces any older readings still waiting.
 */
export class SentTally {
  private readonly counts = new Map<string, { frames: number; bytes: number }>();
  private readonly views = new Set<string>();

  add(deviceId: string, carried: string, bytes: number): void {
    const count = this.counts.get(carried) ?? { frames: 0, bytes: 0 };
    count.frames++;
    count.bytes += bytes;
    this.counts.set(carried, count);
    this.views.add(deviceId);
  }

  /** The note on what was handed over since the last one, largest first, and none when nothing was. */
  take(): string | undefined {
    if (this.counts.size === 0) return undefined;
    const counted = [...this.counts].sort(([, a], [, b]) => b.bytes - a.bytes);
    const views = this.views.size;
    this.counts.clear();
    this.views.clear();
    const parts = counted.map(
      ([carried, { frames, bytes }]) =>
        `${carried} ${frames} ${frames === 1 ? "frame" : "frames"} ${size(bytes)}`,
    );
    // i18n-exempt: a line in the home's own log, never shown in the app
    return `sent to ${views} ${views === 1 ? "view" : "views"} in the last minute: ${parts.join(", ")}`;
  }
}

/** What a frame carried, as the tally names it: an event by its type. */
export function carriedBy(channel: string, payload: unknown): string {
  if (channel !== "inf:event" || typeof payload !== "object" || payload === null) return channel;
  const type = (payload as { type?: unknown }).type;
  return typeof type === "string" ? `${channel}:${type}` : channel;
}

/** What a frame carried, as the tally names it, when its sender said only what kind it is. */
export function carriedOf(about: FrameAbout | undefined): string {
  if (typeof about === "object") return about.channel;
  if (about === "result") return "answers";
  return about ?? "other";
}

/** In decimal kilobytes or megabytes, as the network tools a person compares it with count them. */
function size(bytes: number): string {
  return bytes < 1_000_000
    ? `${(bytes / 1_000).toFixed(1)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
