import { NOTE_COMMENT_LABEL } from "@shared/cardNotes";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { AnnotationPopover } from "../../src/renderer/src/cards/AnnotationControls";
import { ReplyRow } from "../../src/renderer/src/cards/CardThread";
import { CrewmateView } from "../../src/renderer/src/cards/CrewmateView";
import { voiceController } from "../../src/renderer/src/voice/voiceController";
import { CREWMATE_FILES_TASK } from "../fixtures/crewmateTabFiles";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The fields besides the main message show a recording's words as it goes
 * (outside issue #2389; docs/composer.md, "Where the words go"). The review
 * of that change found that a send right after the release left without the
 * last piece, which then landed in the emptied field, and that nothing held
 * these fields to their newest line. The maintainers' review of #3759 found
 * that a newer recording cancelled a send still waiting.
 */

const LINE = "The English forwarded to the French baskets of flowers to greet the princess.";
const LAST = "She left on Friday.";

test("a reply, a crewmate's box and a note's comment show the newest line, and a send takes the last words along", async () => {
  const bridge = fakeBridge(subscribed(await seededHome()));
  bridge.answer("inf:voice:recognizer", { where: "helper" });
  bridge.answer("inf:voice:status", { modelReady: true, firstUse: false });
  bridge.answer("inf:voice:mic-access", { access: "granted" });
  bridge.answer("inf:cards:reply", (cardId) => ({ cardId, messages: [] }));
  bridge.answer("inf:task:steer", { ok: true });
  const start = vi.spyOn(voiceController, "start").mockResolvedValue();
  let lastIn = () => {};
  vi.spyOn(voiceController, "finish").mockImplementation(() => last);
  let last: Promise<void>;
  await openSize();
  await openWindow(bridge);
  await expect
    .poll(() => {
      const { dictation, voiceSupported, voiceModelReady } = useShellStore.getState();
      return dictation?.enabled && voiceSupported && voiceModelReady;
    })
    .toBe(true);
  useShellStore.setState({
    annotationPick: {
      cardId: "noted",
      note: { key: "plan", kind: "text", excerpt: "On Friday", start: 0, line: 1, comment: "" },
      box: { left: 20, top: 20, bottom: 40, right: 200 },
    },
  });
  const replies = () => bridge.requests("inf:cards:reply").map(([, reply]) => reply);
  const fields = [
    {
      drawn: <ReplyRow cardId="ask" />,
      selector: '[data-card-reply="ask"] textarea',
      send: "{Enter}",
      sent: () => replies().filter((reply) => typeof reply === "string"),
    },
    {
      drawn: <CrewmateView taskId={CREWMATE_FILES_TASK} />,
      selector: "[data-crew-composer] textarea",
      send: "{Enter}",
      sent: () => bridge.requests("inf:task:steer").map(([, line]) => line),
    },
    {
      drawn: <AnnotationPopover cardId="noted" />,
      selector: `textarea[aria-label="${NOTE_COMMENT_LABEL}"]`,
      send: "{Meta>}{Enter}{/Meta}",
      sent: () =>
        replies().flatMap((reply) =>
          typeof reply === "string" ? [] : (reply.notes ?? []).map((note) => note.comment.trim()),
        ),
    },
  ];
  for (const { drawn, selector, send, sent } of fields) {
    const host = document.createElement("div");
    host.style.width = "360px";
    document.body.append(host);
    const root = createRoot(host);
    root.render(drawn);
    await expect.poll(() => document.querySelector(selector), { message: selector }).not.toBeNull();
    const box = document.querySelector(selector) as HTMLTextAreaElement;
    box.focus();
    last = new Promise((resolve) => {
      lastIn = resolve;
    });
    start.mockClear();
    useShellStore.getState().startRecording();
    await expect.poll(() => start.mock.lastCall).toBeDefined();
    const listening = start.mock.lastCall?.[0];
    for (let piece = 0; piece < 12; piece++) listening?.onWords(piece, LINE);
    await expect
      .poll(() => box.scrollHeight, { message: selector })
      .toBeGreaterThan(box.clientHeight + 1);
    await expect
      .poll(() => Math.round(box.scrollHeight - box.scrollTop - box.clientHeight), {
        message: selector,
      })
      .toBeLessThanOrEqual(1);

    useShellStore.getState().acceptRecording(true);
    await userEvent.keyboard(send);
    await userEvent.keyboard(send);
    expect(sent(), selector).toEqual([]);
    // Talking again before the send has gone neither stops it nor joins it.
    box.focus();
    useShellStore.getState().startRecording();
    listening?.onWords(12, LAST);
    lastIn();
    await expect.poll(sent, { message: selector }).toEqual([`${`${LINE} `.repeat(12)}${LAST}`]);
    expect(useShellStore.getState().recording, selector).toBe(true);
    useShellStore.getState().abandonRecording();
    root.unmount();
    host.remove();
  }
});
