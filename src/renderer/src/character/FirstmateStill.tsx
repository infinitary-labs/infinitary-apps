import * as m from "@shared/i18n/messages.generated";
import type { Theme } from "@shared/preferences";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useThemeColorsDrawn } from "../app/colorTheme";
import { readLiveVoiceLevel } from "../voice/liveVoiceLevel";
import { takeCharacterEmote } from "./emoteSignal";
import {
  createSim,
  drawFrame,
  fitBacking,
  type PointerGazeConfig,
  resolvePointerSetup,
  type Sim,
} from "./firstmatePainter";
import { FirstmateMachine, type FirstmateState, type MachineSnapshot } from "./machine";
import { figuresGiveBack, onFiguresSeenChange, releaseCanvas } from "./motion";
import { onPixelRatioChange } from "./pixelRatio";
import { onCharacterRequest } from "./requests";
import { stageNow } from "./stageClock";

/**
 * The time between two pictures, long enough for the painter's ember and state
 * blends to arrive at their target rather than be caught mid-ease.
 */
const SETTLE_MS = 400;

// The still first mate: the middle of the window with the crew animation
// switched off (docs/crew-orbits.md, "Showing and hiding the crew").
//
// It is one settled picture. The captain asked that nothing in the middle of
// the window move any more, so this stage draws the frame the character drew
// under Reduce Motion - its crystals and eyes at rest - and never draws a
// second one on a clock: no drift, spin, blink, gaze, fidget, emote or
// listening shape plays on it. A turn starting or ending swaps that still for
// another one, lit or unlit, drawn a beat after the last so the ember arrives
// at its resting strength instead of easing in: two pictures cut between, not
// an animation. A theme switch, the size control's zoom and a move to another
// display draw the kept frame again, in the window's colours and at its
// sharpness. The canvas keeps its state word: its label follows what the first
// mate is doing, because that is the signal, not the paint.
//
// A card's stage part draws the same painter elsewhere and is not this
// component (./stage/cardStage).

export type FirstmateStillProps = {
  /** Attention is on the character: voice recording or text in the input. */
  listening?: boolean;
  /** The Firstmate agent's own turn is running. */
  busy?: boolean;
  /** Preserved animation input that folds the working form into the crystal. */
  crystalActive?: boolean;
  /** The first mate is shortening its conversation: the cinch over working (./cinch). */
  folding?: boolean;
  /** Monotonic count of shortenings begun. */
  foldStarts?: number;
  /** Cards cover the character. */
  hidden?: boolean;
  /** Canvas size in px. Null state is 280-320; docked is 56-72. */
  size?: number;
  /** 0-1 live voice level, read once for the settled frame. */
  level?: number;
  /** The keystrokes typed so far, read once for the settled frame. */
  kick?: number | (() => number);
  /** Monotonic counter; each increment is a submitted turn. */
  submitSignal?: number;
  /** Kept for callers that tune the gaze; the still picture never looks anywhere. */
  followPointer?: boolean | PointerGazeConfig;
  /** The shell's theme: a switch repaints the character in its colours. */
  theme?: Theme;
  style?: React.CSSProperties;
};

/** The one frame this stage drew, so a later repaint draws that same frame. */
type DrawnFrame = {
  now: number;
  real: number;
  snap: MachineSnapshot;
  level: number;
  kick: number;
};

export function FirstmateStill({
  listening = false,
  busy = false,
  crystalActive = false,
  folding = false,
  foldStarts = 0,
  hidden = false,
  size = 280,
  level = 0,
  kick = 0,
  submitSignal = 0,
  followPointer = true,
  theme,
  style,
}: FirstmateStillProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pointerSetupRef = useRef(resolvePointerSetup(followPointer));
  pointerSetupRef.current = resolvePointerSetup(followPointer);
  const readKickRef = useRef(kick);
  readKickRef.current = kick;
  const readKick = useCallback(
    () => (typeof readKickRef.current === "function" ? readKickRef.current() : readKickRef.current),
    [],
  );
  const levelRef = useRef(level);
  levelRef.current = level;
  const simRef = useRef<Sim | null>(null);
  const machineRef = useRef<FirstmateMachine | null>(null);
  const lastSubmit = useRef(submitSignal);
  const greeted = useRef(false);
  const ariaState = useRef<FirstmateState>("idle");
  const drawnRef = useRef<DrawnFrame | null>(null);
  // The base and the color theme over it (docs/themes.md): either one repaints.
  const colorsDrawn = useThemeColorsDrawn();
  const shownColors = `${theme ?? ""}:${colorsDrawn}`;
  const lastTheme = useRef(shownColors);

  /** The character's state word: the one signal this stage still carries. */
  const noteState = useCallback((state: FirstmateState) => {
    ariaState.current = state;
    const canvas = ref.current;
    const label = m.crewFirstmateLabel({ state });
    if (canvas && canvas.getAttribute("aria-label") !== label)
      canvas.setAttribute("aria-label", label);
  }, []);

  /**
   * Draw the settled picture, or draw it again as the window changes: the
   * frame's own inputs are kept, so a repaint after a theme switch or a zoom
   * lands on the very picture the first one drew.
   */
  const paint = useCallback(() => {
    const canvas = ref.current;
    if (!canvas) return;
    // Behind the stack or on a hidden page the canvas gives back its pixels
    // and draws the same frame again on the first frame it is seen.
    if (figuresGiveBack(true)) {
      releaseCanvas(canvas);
      return;
    }
    if (!simRef.current || simRef.current.size !== size)
      simRef.current = createSim(size, canvas, readKick(), foldStarts);
    const sim = simRef.current;
    fitBacking(canvas, size);
    const drawn = drawnRef.current;
    if (!drawn) return;
    drawFrame(
      sim,
      canvas,
      drawn.now,
      drawn.real,
      drawn.snap,
      drawn.level,
      drawn.kick,
      pointerSetupRef.current,
    );
  }, [size, foldStarts, readKick]);

  /**
   * Draw the state the machine is in now as one settled picture. Its clock is
   * the moment it was drawn, so a repaint through `paint` adds no time to it
   * and moves nothing; the heat is drawn at its resting strength, which the
   * painter reaches a beat later than the last picture.
   */
  const drawSettled = useCallback(
    (at: number) => {
      const canvas = ref.current;
      if (!canvas) return;
      const now = Math.max(at, (drawnRef.current?.now ?? 0) + SETTLE_MS);
      const machine = machineRef.current ?? new FirstmateMachine(now);
      machineRef.current = machine;
      machine.setInputs({ listening, busy, crystalActive, folding, hidden }, now);
      const snap = machine.update(now);
      noteState(snap.state);
      drawnRef.current = {
        now,
        real: performance.now(),
        snap,
        level: readLiveVoiceLevel(levelRef.current),
        kick: readKick(),
      };
      paint();
    },
    [listening, busy, crystalActive, folding, hidden, noteState, paint, readKick],
  );

  useLayoutEffect(() => {
    drawSettled(stageNow());
  }, [drawSettled]);

  // The state word follows the first mate's inputs, its turns and each emote
  // asked on the character's channel; it changes the canvas's label and never
  // its picture.
  useEffect(() => {
    let timer = 0;
    const step = () => {
      window.clearTimeout(timer);
      const now = stageNow();
      const machine = machineRef.current ?? new FirstmateMachine(now);
      machineRef.current = machine;
      if (!greeted.current) {
        greeted.current = true;
        machine.requestEmote("greet", now);
      }
      if (submitSignal !== lastSubmit.current) {
        lastSubmit.current = submitSignal;
        machine.noteSubmit(now);
      }
      machine.setInputs({ listening, busy, crystalActive, folding, hidden }, now);
      for (let emote = takeCharacterEmote(); emote; emote = takeCharacterEmote())
        machine.requestEmote(emote, now);
      const snap = machine.update(now);
      noteState(snap.state);
      const due = machine.nextChangeAt();
      if (due !== null) timer = window.setTimeout(step, Math.max(0, due - now) + 1);
    };
    const off = onCharacterRequest(step);
    step();
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [listening, busy, crystalActive, folding, hidden, submitSignal, noteState]);

  // A theme switch re-reads the colours rather than waiting for a time
  // reading, and draws the kept frame in them.
  useEffect(() => {
    if (lastTheme.current === shownColors) return;
    lastTheme.current = shownColors;
    const sim = simRef.current;
    if (!sim) return;
    sim.lastRead = 0;
    paint();
  }, [shownColors, paint]);

  // A size change (the window's zoom) or a move to another display changes
  // the pixel ratio: the kept frame comes back at the new sharpness rather
  // than stretched.
  useEffect(() => onPixelRatioChange(() => paint()), [paint]);

  useEffect(
    () =>
      onFiguresSeenChange(true, () => {
        const canvas = ref.current;
        if (!canvas) return;
        if (figuresGiveBack(true)) releaseCanvas(canvas);
        else if (canvas.width === 0) paint();
      }),
    [paint],
  );

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={m.crewFirstmateLabel({ state: "idle" })}
      style={{ width: size, height: size, display: "block", ...style }}
    />
  );
}
