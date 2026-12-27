import { z } from "zod";

/**
 * The glance's switch (docs/glance.md, "Settings"): one switch in Settings,
 * General, off until a person turns it on, kept per computer in a file of
 * this computer's own, like the card overlay's.
 */
export const savedGlanceSchema = z.object({ on: z.boolean() });
export type SavedGlance = z.infer<typeof savedGlanceSchema>;
export const DEFAULT_GLANCE: SavedGlance = { on: false };

/** The switch as it reads now, and whether this desktop has a glance at all (a Mac and a Windows PC do). */
export const glanceSchema = savedGlanceSchema.extend({ absent: z.boolean() });
export type Glance = z.infer<typeof glanceSchema>;

/** What the window reaches the glance's switch by (`firstmate.glance`). */
export type GlanceApi = {
  settings: () => Promise<Glance>;
  onSettings: (listener: (value: Glance) => void) => () => void;
  set: (next: SavedGlance) => Promise<Glance>;
};
