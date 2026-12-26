import { guardFrameActivation } from "../../src/renderer/src/plugins/frames/frameActivation";
import { FrameController } from "../../src/renderer/src/plugins/frames/frameController";
import { guardFrameEntry } from "../../src/renderer/src/plugins/frames/frameEntry";
import {
  giveFocusBack,
  guardFrameFocus,
  trackFrame,
  whenFrameHeld,
} from "../../src/renderer/src/plugins/frames/frameFocus";
import { hearPresses } from "../../src/renderer/src/plugins/frames/framePress";
import { ReadExecutor } from "../../src/renderer/src/plugins/reads/executor";

/**
 * The window's side of `tests/share-page/frame-focus.spec.ts`: the app's own
 * focus guards over two frames with their own controllers, and the gate a card's link passes, with what
 * it answered for each link a frame asked to open.
 */
const answers: string[] = [];
Object.assign(window, {
  linkAnswers: answers,
  // The window's own move, as when command search closes back into a frame.
  moveInto: (id: string) => giveFocusBack(document.querySelector(`#${id}`)),
  // The home answers a browser that it keeps no focused frame of its own.
  infinitary: { plugins: { focusedFrame: async () => null } },
});
const executor = new ReadExecutor({
  read: async () => null,
  onEvent: () => () => {},
  onPush: () => () => {},
});
const controllers = new Map(
  [...document.querySelectorAll("iframe")].map((frame) => {
    const controller = new FrameController(
      { pluginId: "focus", reads: [], actions: [], onAction: () => {} },
      "dark",
      {
        executor,
        fetch: async () => ({ ok: false, error: { code: "capability_not_granted", message: "" } }),
      },
      { post: (message) => frame.contentWindow?.postMessage(message, "*") },
    );
    trackFrame({ current: frame }, controller);
    return [frame, controller] as const;
  }),
);
window.addEventListener("message", (event) => {
  const frame = [...controllers.keys()].find((each) => each.contentWindow === event.source);
  if (!frame) return;
  controllers.get(frame)?.receive(event.data);
  if (event.ports[0]) hearPresses(frame, event.ports[0]);
  if (event.data?.type === "link")
    whenFrameHeld(
      () => frame,
      () => {
        answers.push(`${frame.id} opened`);
        // What the browser's popup blocker asks before the page may open the link.
        Object.assign(window, { clickLeft: navigator.userActivation?.isActive !== false });
      },
      () => answers.push(`${frame.id} refused`),
    );
});
// App's order.
guardFrameFocus();
guardFrameActivation();
guardFrameEntry();
// A frame gives its channel with its first message, so its document loads once the page listens, as in the app.
for (const frame of controllers.keys()) frame.src = "/frame";
