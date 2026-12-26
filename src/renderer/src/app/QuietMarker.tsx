import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useState } from "react";
import { Badge } from "../design";
import { quietWaitingCards } from "./quietMode";
import { useShellStore } from "./store";

/**
 * Says quiet mode is on, beside the settings gear, with how many cards wait
 * in their tasks (docs/quiet-mode.md, "The count"). While cards wait it is a
 * button that brings them onto the stage, as Show cards waiting in quiet
 * mode does; with none waiting it is a plain status. Shows nothing while
 * quiet mode is off.
 */
export function QuietMarker() {
  const quietMode = useShellStore((s) => s.quietMode);
  const waiting = useShellStore((s) => quietWaitingCards(s).length);
  const showQuietCards = useShellStore((s) => s.showQuietCards);
  // The button unsets every style of its own, so it draws its focus ring itself.
  const [ring, setRing] = useState(false);
  if (!quietMode) return null;
  const noDrag = { WebkitAppRegion: "no-drag" } as React.CSSProperties;
  if (waiting === 0)
    return (
      <span data-quiet-marker style={noDrag}>
        <Badge tone="neutral" dot>
          {m.shellQuietMarker()}
        </Badge>
      </span>
    );
  return (
    <button
      type="button"
      data-quiet-marker
      aria-label={m.shellQuietMarkerShow({ count: waiting })}
      title={m.shellQuietMarkerShow({ count: waiting })}
      onClick={showQuietCards}
      onFocus={(event) => setRing(event.currentTarget.matches(":focus-visible"))}
      onBlur={() => setRing(false)}
      style={{
        all: "unset",
        cursor: "default",
        borderRadius: "var(--radius-s)",
        boxShadow: ring ? "var(--focus-ring)" : undefined,
        ...noDrag,
      }}
    >
      <Badge tone="accent" dot>
        {m.shellQuietMarkerWaiting({ count: waiting })}
      </Badge>
    </button>
  );
}
