import { dayStart } from "@shared/allowMenu";
import { z } from "zod";
import { readSaved, saveWhole } from "./savedFile";

/**
 * How many emails each direction sent today (docs/integrations.md, "A
 * direction as the yes"), in a file of its own in the integrations folder,
 * so a restart does not start the count again. A place is taken before the
 * email leaves and is never given back: an email whose sending failed may
 * still have gone. A file that cannot be read lets none go.
 */

/** The most emails one direction sends in one day, in this computer's time. */
export const DIRECTION_EMAILS_A_DAY_MAX = 10;

const FILE = "direction-emails.json";
const fileSchema = z
  .object({ day: z.number(), sent: z.record(z.string(), z.number().int().nonnegative()) })
  .strict();

export class DirectionEmails {
  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** How many more the direction may send today. */
  left(direction: string): number {
    const sent = this.read();
    return sent ? Math.max(DIRECTION_EMAILS_A_DAY_MAX - (sent[direction] ?? 0), 0) : 0;
  }

  /** Take one of today's places; false when none is left or it could not be kept. */
  take(direction: string): boolean {
    const sent = this.read();
    if (!sent || (sent[direction] ?? 0) >= DIRECTION_EMAILS_A_DAY_MAX) return false;
    try {
      saveWhole(this.root, FILE, {
        day: dayStart(this.now()),
        sent: { ...sent, [direction]: (sent[direction] ?? 0) + 1 },
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Today's counts, none on a new day, or undefined when the file cannot be read. */
  private read(): Record<string, number> | undefined {
    let raw: string;
    try {
      raw = readSaved(this.root, FILE);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
    }
    try {
      const saved = fileSchema.parse(JSON.parse(raw));
      // A clock set back keeps the later day's counts rather than starting again.
      return saved.day >= dayStart(this.now()) ? saved.sent : {};
    } catch {
      return undefined;
    }
  }
}
