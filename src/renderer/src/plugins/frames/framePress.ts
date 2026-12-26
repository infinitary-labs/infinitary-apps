/**
 * Which frame may hold the window's focus in a paired browser
 * (docs/browser-door.md, "Focus in a browser"). The app has Chromium refuse
 * a frame's script the focus (FRAME_ALLOW), so there a frame that holds
 * focus got it from the captain. A browser refuses nothing, so the window
 * needs the captain's own press as proof.
 *
 * A press in a frame passes the page by, and a body's script can post any
 * message the bridge can. So the bridge hands the page one end of a channel
 * with its `ready`, before any other script of the document runs, and says
 * trusted presses there: the script never sees the other end. The bridge
 * says there too when its window gains and loses focus, since the page can
 * go on naming one frame while another holds it (docs/keyboard.md, "Cards
 * and frames").
 */

/** How long a press in a frame explains its focus: Chromium's own activation lifespan. */
const PRESS_LIFESPAN_MS = 5_000;
/** How long after a Tab key its move into a frame may land. */
const TAB_MS = 500;
/** How long a frame may take to say the presses it already began. */
const ANSWER_LIMIT_MS = 1_000;
/** The same for a frame that already took focus, or still owes an answer: a press already on its way. */
const DOUBTED_LIMIT_MS = 100;

type Channel = {
  port: MessagePort;
  pressedAt: number;
  tabbedAt: number;
  /** What waits for each question the frame has yet to answer, oldest first. */
  asked: (() => void)[];
  /** How many of those answers must come before what the frame says of focus is about now. */
  behind: number;
};

const channels = new WeakMap<HTMLIFrameElement, Channel>();
/** Documents whose script took focus from the captain's typing. */
const takers = new WeakSet<HTMLIFrameElement>();

let guarding = false;
let admitted: HTMLIFrameElement | null = null;
let heardFrame = () => {};
/** The page's own window holds focus: no frame does, whatever the page or a late word names. */
let pageHolds = false;
/** Frames that said they gained focus and not yet that they lost it, the latest last. */
const holding = new Set<HTMLIFrameElement>();
let lastHeld: HTMLIFrameElement | null = null;
/** The frame the window itself last put focus on, which Chromium goes on naming when focus moves into another. */
let movedInto: HTMLIFrameElement | null = null;
/**
 * The captain's last act in the page, or the last move of focus that stood. A press or a Tab
 * explains the one move after it: a script that takes focus later cannot lean on it.
 */
let actedAt = Number.NEGATIVE_INFINITY;
let tabbedAt = Number.NEGATIVE_INFINITY;

/**
 * Starts asking for proof; `heard` runs each time a frame says a press, a Tab or where focus is.
 *
 * Every move of the window's own into a frame is a `focus()` on the frame element, from many
 * places, and Firefox tells the page nothing of it: so each says itself here that it was one.
 */
export function startAdmitting(heard: () => void): () => void {
  guarding = true;
  heardFrame = heard;
  const { focus } = HTMLIFrameElement.prototype;
  HTMLIFrameElement.prototype.focus = function (options) {
    // Focusing the frame the page still names moves nothing: the page lets go of it first.
    if (document.activeElement === this && frameInFocus() !== this) this.blur();
    focus.call(this, options);
    if (document.activeElement !== this) return;
    movedInto = this;
    admitFrame(this);
  };
  return () => {
    Reflect.deleteProperty(HTMLIFrameElement.prototype, "focus");
    guarding = false;
    heardFrame = () => {};
    pageTookFocus();
    pageHolds = false;
  };
}

/** Whether frames must prove their focus here: a paired browser, never the app. */
export function provesFocus(): boolean {
  return guarding;
}

/** The page's own window took focus, by the captain's act, the window's or by itself. */
export function pageTookFocus(): void {
  pageHolds = true;
  admitted = null;
  lastHeld = null;
  movedInto = null;
  holding.clear();
}

/** The page's own window lost focus, to a frame or to another window. */
export function pageLostFocus(): void {
  pageHolds = false;
}

/** The frame that holds the window's focus, by the frames' own word first and then by the page's. */
export function frameInFocus(): HTMLIFrameElement | null {
  const active = document.activeElement;
  const named = active instanceof HTMLIFrameElement ? active : null;
  if (!guarding) return named;
  if (pageHolds) return null;
  for (const frame of holding) if (!frame.isConnected) holding.delete(frame);
  const latest = [...holding].at(-1);
  if (latest) return latest;
  // No frame says so: the window is behind another, or a frame has yet to say it took focus.
  return named !== null && named === movedInto && lastHeld?.isConnected ? lastHeld : named;
}

/** The mount was pointed at a new document, whose bridge brings a channel of its own. */
export function expectPresses(at: { readonly current: HTMLIFrameElement | null }): void {
  const frame = at.current;
  if (!frame) return;
  channels.get(frame)?.port.close();
  channels.delete(frame);
  takers.delete(frame);
  holding.delete(frame);
  if (lastHeld === frame) lastHeld = null;
  if (admitted === frame) admitted = null;
}

/** Takes the channel a document's bridge sent. Only the first counts: a script can send another. */
export function hearPresses(frame: HTMLIFrameElement, port: MessagePort): void {
  if (channels.has(frame)) return;
  const channel: Channel = {
    port,
    pressedAt: Number.NEGATIVE_INFINITY,
    tabbedAt: Number.NEGATIVE_INFINITY,
    asked: [],
    behind: 0,
  };
  channels.set(frame, channel);
  port.onmessage = ({ data }) => {
    if (data === "said") {
      channel.behind = Math.max(0, channel.behind - 1);
      channel.asked.shift()?.();
      return;
    }
    if (data === "press") channel.pressedAt = performance.now();
    else if (data === "tab") channel.tabbedAt = performance.now();
    else if (data === "kept") channel.tabbedAt = Number.NEGATIVE_INFINITY;
    else if (data === "focus" && channel.behind === 0) {
      holding.delete(frame);
      holding.add(frame);
      lastHeld = frame;
    } else if (data === "blur") holding.delete(frame);
    if (channel.behind === 0) heardFrame();
  };
  heardFrame();
}

/** The window itself, or the captain, put focus in `frame`. */
export function admitFrame(frame: HTMLIFrameElement): void {
  if (!guarding) return;
  admitted = frame;
  // Focus moved on from the frame that last said it held it, though its word of that is still to come.
  if (lastHeld !== frame) {
    holding.clear();
    lastHeld = null;
  }
  notePageAct();
}

export function admittedFrame(): HTMLIFrameElement | null {
  return admitted;
}

/** Whether focus in `frame` is the captain's: always in the app, where no script can take it. */
export function frameAdmitted(frame: HTMLIFrameElement): boolean {
  return !guarding || (admitted === frame && !takers.has(frame));
}

/** Whether `frame` holds the window's focus and the captain put it there. */
export function holdsAdmittedFocus(frame: HTMLIFrameElement | null): boolean {
  return frame !== null && frameInFocus() === frame && frameAdmitted(frame);
}

/** Whether `frame` itself says it holds focus. */
export function saysFocus(frame: HTMLIFrameElement): boolean {
  return holding.has(frame);
}

/** Whether the bridge of `frame` has given the page its channel. */
export function saysPresses(frame: HTMLIFrameElement): boolean {
  return channels.has(frame);
}

/** Whether the captain's press in `frame`, or a Tab, since their last act explains its focus. */
export function moveExplained(frame: HTMLIFrameElement): boolean {
  const now = performance.now();
  const pressedAt = channels.get(frame)?.pressedAt ?? Number.NEGATIVE_INFINITY;
  if (pressedAt > actedAt && now - pressedAt < PRESS_LIFESPAN_MS) return true;
  if (now - tabbedAt < TAB_MS) return true;
  const fromTabbedAt = (admitted && channels.get(admitted)?.tabbedAt) ?? Number.NEGATIVE_INFINITY;
  return fromTabbedAt > actedAt && now - fromTabbedAt < TAB_MS;
}

/** A Tab in the page moved focus within the page, or a control used it: its one move is made. */
export function tabStayed(): void {
  tabbedAt = Number.NEGATIVE_INFINITY;
}

/** The captain pressed or typed in the page itself. */
export function notePageAct(tab = false): void {
  actedAt = performance.now();
  tabbedAt = tab ? actedAt : Number.NEGATIVE_INFINITY;
}

/**
 * Asks `frame` which presses it began before now. `soon` resolves once it has said them, to true,
 * or when it has had long enough, to false; `said` once it has, however late: whether it began one.
 */
export function askPresses(frame: HTMLIFrameElement): {
  soon: Promise<boolean>;
  said: Promise<boolean>;
} {
  const channel = channels.get(frame);
  if (!channel) return { soon: Promise.resolve(true), said: Promise.resolve(false) };
  const askedAt = performance.now();
  const limit = takers.has(frame) || channel.asked.length > 0 ? DOUBTED_LIMIT_MS : ANSWER_LIMIT_MS;
  const said = new Promise<boolean>((resolve) => {
    channel.asked.push(() => resolve(channel.pressedAt >= askedAt));
  });
  channel.port.postMessage("ask");
  const soon = new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), limit);
    void said.then(() => {
      window.clearTimeout(timer);
      resolve(true);
    });
  });
  return { soon, said };
}

/** The page gave up waiting for `frame` and moved focus on: what the frame says until it answers is of before. */
export function leaveBehind(frame: HTMLIFrameElement): void {
  const channel = channels.get(frame);
  if (channel) channel.behind = channel.asked.length;
}

/** A press in `frame` whose move was undone before the frame said it explains no later move. */
export function forgetPress(frame: HTMLIFrameElement): void {
  const channel = channels.get(frame);
  if (channel) channel.pressedAt = Number.NEGATIVE_INFINITY;
}

/** From here until its next document, nothing `frame` asks for counts as the captain's own press. */
export function noteTaker(frame: HTMLIFrameElement): void {
  takers.add(frame);
}
