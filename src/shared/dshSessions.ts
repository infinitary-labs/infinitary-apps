import { z } from "zod";

/**
 * The DeepSeek Harness sessions open on this computer right now, as the
 * DSH runtime itself has them open (`$DSH_HOME/sessions`, one directory per
 * session, its `session.lock` held while a DSH process owns it). The orbit
 * shows each as a crewmate beside the first mate's own crew.
 */
export const dshSessionViewSchema = z.object({
  /** The DSH session id, as the DSH runtime names it ("session-<uuid>"). */
  id: z.string(),
  /** Its latest title, when DSH has titled it. */
  title: z.string().nullable(),
  /** The working directory it runs in. */
  cwd: z.string().nullable(),
  /** The last part of `cwd`: the project's name on the stage. */
  project: z.string(),
  createdAt: z.number(),
  /** The time of its last recorded event. */
  updatedAt: z.number(),
  /** Whether a turn is running in it now. */
  running: z.boolean(),
});
export type DshSessionView = z.infer<typeof dshSessionViewSchema>;

/**
 * The crew id a DSH session takes on the orbit. A task's id is a uuid of
 * the app's own, so the prefix keeps the two apart: an id starting with it
 * is never a task's record.
 */
export const DSH_CREW_PREFIX = "dsh:";

/** The crew id a DSH session takes on the orbit. */
export function dshCrewId(sessionId: string): string {
  return `${DSH_CREW_PREFIX}${sessionId}`;
}

/** Whether a crew id on the orbit is a DSH session's, not a task's. */
export function isDshCrewId(id: string): boolean {
  return id.startsWith(DSH_CREW_PREFIX);
}
