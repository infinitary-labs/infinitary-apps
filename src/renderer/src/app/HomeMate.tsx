import { memo, useEffect, useRef } from "react";
import { setCharacterBehindCards } from "../character/behindCards";
import { Firstmate } from "../character/Firstmate";
import { motionToken } from "../design/motion";
import { useCardUp } from "./LastTurn";
import { STAGE_LIFT_EASE, STAGE_TOP } from "./stage/entryView";
import { useShellStore } from "./store";

/**
 * Whether the first mate listens: hold-to-talk is recording, or the main
 * message has a draft. Only whether, so typing never re-renders the stage.
 */
export const useListening = () => useShellStore((s) => s.recording || s.inputText.length > 0);

/** The keystroke count, read by the character's own frame: typing never renders the stage. */
const readKick = () => useShellStore.getState().kick;

/**
 * The first mate, window-centred, painted behind the rails and cards, with
 * nothing drawn around it: the home stage holds one settled picture, so the
 * crew ring, its labels and its marks are not drawn at all and nothing in
 * the middle of the window moves. A card covers it and it fades as before.
 *
 * The crew itself is untouched: the store still feeds the one model
 * (character/crew/crewSignal.ts), which the ambient music's crew level and
 * the Tasks panel read.
 */
export const HomeMate = memo(function HomeMate() {
  const listening = useListening();
  const submitted = useShellStore((s) => s.submitted);
  const firstmateBusy = useShellStore((s) => s.firstmateBusy);
  const firstmateFolding = useShellStore((s) => s.firstmateFolding);
  const firstmateFoldStarts = useShellStore((s) => s.firstmateFoldStarts);
  const showCards = useCardUp();
  const theme = useShellStore((s) => s.theme);
  const frameRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showCards) {
      setCharacterBehindCards(false);
      return;
    }
    const frame = frameRef.current;
    const duration = frame ? motionToken(frame, "--dur-slow") : 0;
    if (duration <= 0) {
      setCharacterBehindCards(true);
      return;
    }
    const timer = window.setTimeout(() => setCharacterBehindCards(true), duration);
    return () => window.clearTimeout(timer);
  }, [showCards]);
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      <div
        ref={frameRef}
        data-character-frame=""
        inert={showCards}
        style={{
          position: "absolute",
          left: "50%",
          top: `var(--crew-camera-top, ${STAGE_TOP})`,
          transform: "translate(-50%,-50%)",
          opacity: showCards ? 0 : 1,
          visibility: showCards ? "hidden" : "visible",
          transition: `opacity var(--dur-slow) var(--ease-out), visibility 0s ${showCards ? "var(--dur-slow)" : "0s"},${STAGE_LIFT_EASE}`,
        }}
      >
        <Firstmate
          listening={listening}
          busy={firstmateBusy}
          folding={firstmateFolding}
          foldStarts={firstmateFoldStarts}
          hidden={showCards}
          size={300}
          kick={readKick}
          submitSignal={submitted}
          theme={theme}
        />
      </div>
    </div>
  );
});
