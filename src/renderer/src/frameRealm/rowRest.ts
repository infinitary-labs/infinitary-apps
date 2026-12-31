import type { FrameBridgeApi } from "@shared/plugins/bridge";
import { PANEL_REST_ACTION, type PanelRest } from "@shared/plugins/panelActionIds";

/**
 * How long the pointer stays still on one task before the app hears it rests
 * there. A pointer crossing a list moves again well within this, so it
 * prepares nothing on its way.
 */
export const REST_MS = 50;

type Clock = { after: (ms: number, run: () => void) => () => void };
const pageClock: Clock = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Which task a panel's page rests on, so the window can prepare the card a
 * press on it would show (docs/renderer.md, "The card you point at"). The
 * panel names the task the pointer or the keyboard is on (`point.peekTask`);
 * this says when that counts as a rest: once a pointer has been still for
 * `REST_MS`, at once for the keyboard's focus, and at once as a button goes
 * down. The window hears no move or scroll inside a frame, so only the page
 * can tell. A press lets go of the named task before its click opens it, so
 * the last rest stands until that click has been made.
 */
export function createRowRest(send: (rest: PanelRest) => void, clock: Clock = pageClock) {
  let named: string | null = null;
  /** The task the pointer is on, which a press is on even while the keyboard's focus names another. */
  let under: string | null = null;
  /** The task the window was last told of. */
  let told: string | null = null;
  let byKeyboard = false;
  let repeating = false;
  let down = false;
  let stopWaiting = () => {};

  const tell = (by: "pointer" | "key" | "press", taskId = named) => {
    stopWaiting();
    if (taskId === null) return;
    told = taskId;
    send({ taskId, by });
  };
  const settle = () => {
    stopWaiting();
    if (named === null || down) return;
    if (byKeyboard) {
      // A held arrow key sweeps the list as a moving pointer does.
      if (!repeating) tell("key");
    } else stopWaiting = clock.after(REST_MS, () => tell("pointer"));
  };
  /** After the event that let go: a click or key opens the task within that same event. */
  const letGoSoon = () => {
    stopWaiting();
    if (told === null || down) return;
    stopWaiting = clock.after(0, () => {
      told = null;
      send(null);
    });
  };
  const sweepEnded = () => {
    if (!repeating) return;
    repeating = false;
    if (byKeyboard && named !== null && named !== told) settle();
  };
  return {
    /** The panel named the task it is on, or none. */
    name(taskId: string | null) {
      named = taskId;
      if (taskId !== null && !byKeyboard) under = taskId;
      if (taskId === null) letGoSoon();
      else if (taskId !== told) settle();
      else stopWaiting();
    },
    /** The pointer moved, or the page scrolled under it. */
    moved() {
      if (named !== null && named !== told && !byKeyboard) settle();
    },
    /** The pointer reached something: what is named next, it names. */
    pointing() {
      byKeyboard = false;
      under = null;
    },
    keyDown(repeat: boolean) {
      byKeyboard = true;
      if (repeat) repeating = true;
      // A new key ends the sweep where it is: Enter opens the task it stopped on.
      else sweepEnded();
    },
    keyUp: sweepEnded,
    pressed() {
      byKeyboard = false;
      tell("press", under ?? named);
      down = true;
    },
    released() {
      if (!down) return;
      down = false;
      if (named === null) letGoSoon();
      else tell("pointer");
    },
  };
}

/** Follows the pointer and the keyboard in `doc` for `createRowRest`, telling the window over the bridge. */
export function followRowRest(
  doc: Document,
  bridge: FrameBridgeApi,
): (taskId: string | null) => void {
  // A host that prepares nothing, such as a phone's, may not know the action.
  const rest = createRowRest((value) => {
    bridge.action(PANEL_REST_ACTION, value).catch(() => {});
  });
  // At capture, before the panel's own handlers let go of the row they are on.
  const hear = <K extends keyof DocumentEventMap>(
    kind: K,
    heard: (event: DocumentEventMap[K]) => void,
  ) => doc.addEventListener(kind, heard, { capture: true, passive: true });
  hear("pointerover", rest.pointing);
  hear("pointermove", rest.moved);
  hear("scroll", rest.moved);
  hear("pointerdown", (event) => {
    if (event.button === 0) rest.pressed();
  });
  hear("pointerup", rest.released);
  hear("pointercancel", rest.released);
  hear("keydown", (event) => rest.keyDown(event.repeat));
  hear("keyup", rest.keyUp);
  return rest.name;
}
