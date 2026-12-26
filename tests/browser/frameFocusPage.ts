import { guardFrameEntry } from "../../src/renderer/src/plugins/frames/frameEntry";
import { guardFrameFocus, whenFrameHeld } from "../../src/renderer/src/plugins/frames/frameFocus";
import { hearPresses } from "../../src/renderer/src/plugins/frames/framePress";

/**
 * The window's side of `tests/share-page/frame-focus.spec.ts`: the app's own
 * focus guards over two frames, and the gate a card's link passes, with what
 * it answered for each link a frame asked to open.
 */
const answers: string[] = [];
Object.assign(window, {
  linkAnswers: answers,
  // The home answers a browser that it keeps no focused frame of its own.
  infinitary: { plugins: { focusedFrame: async () => null } },
});
window.addEventListener("message", (event) => {
  const frame = [...document.querySelectorAll("iframe")].find(
    (each) => each.contentWindow === event.source,
  );
  if (!frame) return;
  if (event.ports[0]) hearPresses(frame, event.ports[0]);
  if (event.data?.type === "link")
    whenFrameHeld(
      () => frame,
      () => answers.push(`${frame.id} opened`),
      () => answers.push(`${frame.id} refused`),
    );
});
guardFrameEntry();
guardFrameFocus();
