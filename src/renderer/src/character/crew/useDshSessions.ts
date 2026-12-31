import type { DshSessionView } from "@shared/dshSessions";
import { useEffect, useState } from "react";
import { appReadExecutor } from "../../plugins/reads/appExecutor";

const NONE: readonly DshSessionView[] = [];

/**
 * The DeepSeek Harness sessions open on this computer right now, read from
 * the DSH runtime's own session store (`crew.dshSessions`, polled: sessions
 * open and close outside the app). The orbit paints them beside the crew.
 */
export function useDshSessions(): readonly DshSessionView[] {
  const [sessions, setSessions] = useState<readonly DshSessionView[]>(NONE);
  useEffect(
    () =>
      appReadExecutor().subscribe(
        "crew.dshSessions",
        {},
        {
          onValue: (value) => setSessions(value as DshSessionView[]),
          onError: () => setSessions(NONE),
        },
      ),
    [],
  );
  return sessions;
}
