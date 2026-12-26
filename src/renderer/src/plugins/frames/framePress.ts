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
 * trusted presses there: the script never sees the other end.
 */

/** How long a press in a frame explains its focus: Chromium's own activation lifespan. */
const PRESS_LIFESPAN_MS = 5_000;
/** How long after a Tab key its move into a frame may land. */
const TAB_MS = 500;
/** How long a frame may take to say the presses it already began. */
const ANSWER_LIMIT_MS = 1_000;

type Channel = {
  port: MessagePort;
  pressedAt: number;
  tabbedAt: number;
  answered: Set<() => void>;
};

const channels = new WeakMap<HTMLIFrameElement, Channel>();
/** Documents whose script took focus from the captain's typing. */
const takers = new WeakSet<HTMLIFrameElement>();

let guarding = false;
let admitted: HTMLIFrameElement | null = null;
let onPress = () => {};
/**
 * The captain's last act in the page, or the last move of focus that stood. A press or a Tab
 * explains the one move after it: a script that takes focus later cannot lean on it.
 */
let actedAt = Number.NEGATIVE_INFINITY;
let tabbedAt = Number.NEGATIVE_INFINITY;

/** Starts asking for proof; `heard` runs each time a frame says a press or a Tab. */
export function startAdmitting(heard: () => void): () => void {
  guarding = true;
  onPress = heard;
  return () => {
    guarding = false;
    admitted = null;
    onPress = () => {};
  };
}

/** The mount was pointed at a new document, whose bridge brings a channel of its own. */
export function expectPresses(at: { readonly current: HTMLIFrameElement | null }): void {
  const frame = at.current;
  if (!frame) return;
  channels.get(frame)?.port.close();
  channels.delete(frame);
  takers.delete(frame);
  if (admitted === frame) admitted = null;
}

/** Takes the channel a document's bridge sent. Only the first counts: a script can send another. */
export function hearPresses(frame: HTMLIFrameElement, port: MessagePort): void {
  if (channels.has(frame)) return;
  const channel: Channel = {
    port,
    pressedAt: Number.NEGATIVE_INFINITY,
    tabbedAt: Number.NEGATIVE_INFINITY,
    answered: new Set(),
  };
  channels.set(frame, channel);
  port.onmessage = ({ data }) => {
    if (data === "press") channel.pressedAt = performance.now();
    else if (data === "tab") channel.tabbedAt = performance.now();
    else {
      for (const answer of [...channel.answered]) answer();
      return;
    }
    onPress();
  };
  onPress();
}

/** The window itself, or the captain, put focus in `frame`. */
export function admitFrame(frame: HTMLIFrameElement): void {
  if (!guarding) return;
  admitted = frame;
  notePageAct();
}

export function admittedFrame(): HTMLIFrameElement | null {
  return admitted;
}

export function nothingAdmitted(): void {
  admitted = null;
}

/** Whether focus in `frame` is the captain's: always in the app, where no script can take it. */
export function frameAdmitted(frame: HTMLIFrameElement): boolean {
  return !guarding || (admitted === frame && !takers.has(frame));
}

/** Whether `frame` holds the window's focus and the captain put it there. */
export function holdsAdmittedFocus(frame: HTMLIFrameElement | null): boolean {
  return frame !== null && document.activeElement === frame && frameAdmitted(frame);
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

/** The captain pressed or typed in the page itself. */
export function notePageAct(tab = false): void {
  actedAt = performance.now();
  tabbedAt = tab ? actedAt : Number.NEGATIVE_INFINITY;
}

/** Resolves once `frame` has said every press it began before now, or cannot answer in time. */
export function pressesSaid(frame: HTMLIFrameElement): Promise<void> {
  const channel = channels.get(frame);
  if (!channel) return Promise.resolve();
  return new Promise((resolve) => {
    const answer = () => {
      window.clearTimeout(timer);
      channel.answered.delete(answer);
      resolve();
    };
    const timer = window.setTimeout(answer, ANSWER_LIMIT_MS);
    channel.answered.add(answer);
    channel.port.postMessage("ask");
  });
}

/** From here until its next document, nothing `frame` asks for counts as the captain's own press. */
export function noteTaker(frame: HTMLIFrameElement): void {
  takers.add(frame);
}
