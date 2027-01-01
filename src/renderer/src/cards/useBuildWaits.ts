import type { BuildWaits, ReadBuildWaits } from "@shared/buildWaits";
import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { useEffect, useState } from "react";
import { windowSeen } from "../ambient/windowSeen";
import { renewWhileSeen } from "../plugins/reads/renewWhileSeen";

/** How often a shown plan card reads the waits: well inside the ten seconds a line's reading counts as current. */
const RENEW_MS = 4_000;
/** The home asks a computer at rest behind its first answer, so an unknown wait is read once more this soon. */
const AGAIN_MS = 1_000;

/**
 * The heavy runs waiting where a plan's builds may run (docs/task-graph.md,
 * "Settings picked at approval"), read while its card is shown and the
 * window seen, apart from the menu's own rows. Null while nothing is known,
 * a failed read and one unanswered too long included, since an old count
 * would pass for the wait now.
 */
export function useBuildWaits(
  cardId: string,
  /** The approval's action, or undefined where none is shown. */
  actionId: string | undefined,
): ReadBuildWaits | null {
  const [held, setHeld] = useState<{ of: string; waits: ReadBuildWaits | null } | null>(null);
  const of = `${cardId}\n${actionId}`;
  useEffect(() => {
    if (actionId === undefined) return;
    let live = true;
    let asked = 0;
    // The newest request answered so far, and when. On a slow connection a later one is already out by then.
    let answered = 0;
    let answeredAt = 0;
    let askedAgain = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const keep = (said: BuildWaits | null) => {
      const waits = said?.ok ? said : null;
      // Most reads change nothing, and then nothing is drawn again.
      setHeld((now) =>
        now?.of === of && JSON.stringify(now.waits) === JSON.stringify(waits) ? now : { of, waits },
      );
    };
    const read = () => {
      const asking = ++asked;
      if (answered > 0 && performance.now() - answeredAt > RESOURCE_MAX_AGE_MS) keep(null);
      const newest = () => {
        if (!live || asking < answered) return false;
        answered = asking;
        answeredAt = performance.now();
        return true;
      };
      window.infinitary.cards.buildWaits?.(cardId, actionId).then(
        (said) => {
          if (!newest()) return;
          keep(said);
          if (askedAgain || !said.ok) return;
          askedAgain = true;
          if (said.computers.some((each) => each.waiting === undefined))
            again = setTimeout(read, AGAIN_MS);
        },
        () => {
          if (newest()) keep(null);
        },
      );
    };
    if (windowSeen.now()) read();
    const stop = renewWhileSeen(windowSeen, read, RENEW_MS);
    return () => {
      live = false;
      clearTimeout(again);
      stop();
    };
  }, [cardId, actionId, of]);
  return held?.of === of ? held.waits : null;
}
