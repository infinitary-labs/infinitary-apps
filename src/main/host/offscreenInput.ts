import type { FramePoint, PageFrames, SessionSend } from "./taskBrowserFrames";

/**
 * Pointer input to a page whose browser does not find the frame under it
 * (docs/task-browser.md, "Frames"): one drawn offscreen, which shows no
 * window, so an event sent to the page stays in the page's own document, even
 * over a frame from another site; and a Google Chrome or Microsoft Edge page,
 * which Chrome lays out at one pixel per point and then, on a 2x screen,
 * sends an event aimed at a frame nested in another site's frame to the outer
 * one (issue 2623). A browser's search starts at the session an event is sent
 * on, so this finds the frame first and sends the event on that frame's
 * session, at the same place in the frame.
 *
 * Finding a frame asks the page, so each input waits until the one before
 * it was sent: a key never overtakes the press before it. It never waits
 * for that one's answer, which a press that opens a dialog holds back.
 */
export function inputThroughFrames(
  send: SessionSend,
  frames: () => PageFrames,
  /**
   * How many frames deep a point must be for its event to leave the page's own
   * session. Chrome reports the start of a `draggable` drag only through the
   * page's session, so a page whose browser misplaces only the deepest clicks
   * keeps every other event there.
   */
  fromDepth = 1,
): SessionSend {
  let lastSent: Promise<void> = Promise.resolve();
  /** The frames the last press went into, from the page down, until its release. */
  let pressed: FramePoint["chain"] | undefined;

  const place = async (event: Record<string, unknown>): Promise<FramePoint> => {
    const point = { x: Number(event.x), y: Number(event.y) };
    if (event.type === "mouseWheel") return frames().at(point);
    if (event.type === "mousePressed") {
      const at = await frames().at(point);
      pressed = at.chain;
      return at;
    }
    // As a real mouse does, a drag stays with the frame it began in, wherever
    // the pointer goes; that frame may have gone away since.
    const released = event.type === "mouseReleased";
    const held = released || Number(event.buttons ?? 0) > 0 ? pressed : undefined;
    pressed = released ? undefined : held;
    return (held && (await frames().within(held, point))) ?? (await frames().at(point));
  };

  const reach = async (event: Record<string, unknown>): Promise<FramePoint> => {
    const at = await place(event);
    return at.chain.length >= fromDepth
      ? at
      : { x: Number(event.x), y: Number(event.y), chain: [] };
  };

  return async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> => {
    if (sessionId || !/^Input\./.test(method)) return send<T>(method, params, sessionId);
    const before = lastSent;
    let isSent = (): void => undefined;
    lastSent = new Promise((resolve) => {
      isSent = resolve;
    });
    await before;
    let answer: Promise<T>;
    try {
      if (method === "Input.dispatchMouseEvent") {
        const { x, y, chain } = await reach(params);
        answer = send<T>(method, { ...params, x, y }, chain.at(-1)?.sessionId);
      } else answer = send<T>(method, params);
    } finally {
      isSent();
    }
    return answer;
  };
}
