/**
 * Who tries a bug labeled "needs reproduce" (docs/outside-intake.md, "Who tries a bug"): GitHub's
 * machines first, for a stated time, then the crew. The hand-off decides it for each bug and writes
 * it as `tries` in its index, the one record both sides read, so no bug is tried in both places at
 * once and none waits without end:
 *
 * - `{by: "github", startBy, crewFrom}`: the lab may start the bug until `startBy`, and the crew
 *   takes it at `crewFrom` unless a hand-off says otherwise before;
 * - `{by: "crew", why, from}`: the crew's since `from`, for good while the label stays on;
 * - `{by: "nobody"}`: GitHub reproduced it.
 *
 * `onMac` on either of the first two says that the crew's step runs on a Mac.
 */

import { START_HOURS, TRY_HOURS, WAIT_HOURS } from "../sending.mjs";
import { cannotTry } from "./list.mjs";

const HOUR = 3_600_000;
const at = (time) => Date.parse(time);
const iso = (ms) => new Date(ms).toISOString();

/** GitHub may try on Linux a bug whose report names a Mac or no system (`runnerOf`), and a fault only a Mac shows would stay unseen there. */
const onMac = (digest) => digest && (!digest.platform || digest.platform === "mac");

/**
 * The turn a hand-off at `now` writes for one bug. `known` is its digest with the act it was read
 * at, `labeledAt` when it got its label, `before` the turn the previous hand-off wrote, and `lab`
 * what this hand-off read of the lab, null when it could not. The times count from the label, never
 * from a hand-off, since a round takes a bug no hand-off named for that long (`whoTriesNow`); and a
 * newer hand-off only ever ends GitHub's time sooner.
 */
export function whoTries({ number, known, labeledAt, tags = null, lab = null, before, now }) {
  const where = onMac(known?.digest) ? { onMac: true } : {};
  const crew = (why) => ({ by: "crew", why, from: iso(now), ...where });
  const ends = (lab?.entries ?? []).filter((entry) => entry.number === number && entry.actAt === known?.actAt);
  if (before?.by === "nobody" || ends.some((entry) => entry.status === "reproduced")) return { by: "nobody" };
  if (before?.by === "crew") return before;
  if (ends.length) return crew(ends.at(-1).status);
  const cannot = cannotTry(known?.digest, tags) ?? (lab?.off ? "off" : null);
  if (!before && cannot) return crew(cannot);
  const turn = before ?? { by: "github", startBy: iso(at(labeledAt) + START_HOURS * HOUR), crewFrom: iso(at(labeledAt) + WAIT_HOURS * HOUR), ...where };
  if (now >= at(turn.crewFrom)) return crew("late");
  // A try may still run though GitHub starts no other, so the crew waits that one out.
  return cannot ? { ...turn, startBy: iso(Math.min(at(turn.startBy), now)), crewFrom: iso(Math.min(at(turn.crewFrom), now + TRY_HOURS * HOUR)) } : turn;
}
