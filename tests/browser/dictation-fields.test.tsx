import { NOTE_COMMENT_LABEL } from "@shared/cardNotes";
import { RETURN_CONTROL_LABEL } from "@shared/taskBrowser";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { AnnotationPopover } from "../../src/renderer/src/cards/AnnotationControls";
import { ReplyRow } from "../../src/renderer/src/cards/CardThread";
import { CrewmateView } from "../../src/renderer/src/cards/CrewmateView";
import { TaskBrowserView } from "../../src/renderer/src/cards/TaskBrowserView";
import { voiceController } from "../../src/renderer/src/voice/voiceController";
import { CREWMATE_FILES_TASK } from "../fixtures/crewmateTabFiles";
import { type Answers, type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The fields besides the main message show a recording's words as it goes
 * (outside issue #2389; docs/composer.md, "Where the words go"). The review
 * of that change found that a send right after the release left without the
 * last piece, which then landed in the emptied field, and that nothing held
 * these fields to their newest line. The maintainers' review of #3759 found
 * that a newer recording cancelled a send still waiting, and the review of the
 * fix that a newer recording's words could go out in the earlier message.
 */

const LINE = "The English forwarded to the French baskets of flowers to greet the princess.";
const LAST = "She left on Friday.";

const start = vi.spyOn(voiceController, "start").mockResolvedValue();
let home: Answers;
let bridge: FakeBridge;
let lastIn = () => {};
let last: Promise<void>;

beforeAll(async () => {
  home = subscribed(await seededHome());
  bridge = fakeBridge(home);
  bridge.answer("inf:voice:recognizer", { where: "helper" });
  bridge.answer("inf:voice:status", { modelReady: true, firstUse: false });
  bridge.answer("inf:voice:mic-access", { access: "granted" });
  bridge.answer("inf:cards:reply", (cardId) => ({ cardId, messages: [] }));
  bridge.answer("inf:task:steer", { ok: true });
  vi.spyOn(voiceController, "finish").mockImplementation(() => last);
  await openSize();
  await openWindow(bridge);
});

/** Holds the dictation key in the focused field, and answers what its recording is told. */
async function record() {
  await expect
    .poll(() => {
      const { dictation, voiceSupported, voiceModelReady } = useShellStore.getState();
      return dictation?.enabled && voiceSupported && voiceModelReady;
    })
    .toBe(true);
  last = new Promise((resolve) => {
    lastIn = resolve;
  });
  start.mockClear();
  useShellStore.getState().startRecording();
  await expect.poll(() => start.mock.lastCall).toBeDefined();
  const listening = start.mock.lastCall?.[0];
  if (!listening) throw new Error("The recording never started");
  return listening;
}

test("a reply, a crewmate's box and a note's comment show the newest line, and a send takes the last words along", async () => {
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
    const listening = await record();
    for (let piece = 0; piece < 12; piece++) listening.onWords(piece, LINE);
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
    listening.onWords(12, LAST);
    lastIn();
    await expect.poll(sent, { message: selector }).toEqual([`${`${LINE} `.repeat(12)}${LAST}`]);
    expect(useShellStore.getState().recording, selector).toBe(true);
    useShellStore.getState().abandonRecording();
    root.unmount();
    host.remove();
  }
});

test("Return control takes the words said into the request beside the page, and leaves a newer recording's in the field", async () => {
  const handle = { session: "run-1", generation: 1 };
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads no task detail");
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    browser: {
      state: "open",
      site: "keys.example",
      url: "https://keys.example/sign-in",
      title: "Sign in",
      control: "captain",
      ...handle,
    },
  }));
  bridge.answer("inf:browser:return", { ok: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(
    <TaskBrowserView
      taskId={CREWMATE_FILES_TASK}
      onDrawn={() => {}}
      request={{
        cardId: "sign-in",
        handoff: handle,
        open: true,
        width: 360,
        column: <ReplyRow cardId="sign-in" />,
        line: null,
      }}
    />,
  );
  const giveBack = page.getByRole("button", { name: RETURN_CONTROL_LABEL });
  await expect.element(giveBack).toBeVisible();
  const box = document.querySelector('[data-card-reply="sign-in"] textarea') as HTMLTextAreaElement;
  box.focus();
  const first = await record();
  const firstIn = lastIn;
  (giveBack.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  box.focus();
  const newer = await record();
  newer.onWords(0, "Then the docs.");
  expect(bridge.requests("inf:browser:return")).toEqual([]);

  first.onWords(0, "Signed in.");
  firstIn();
  await expect
    .poll(() => bridge.requests("inf:browser:return"))
    .toEqual([[CREWMATE_FILES_TASK, handle, { words: "Signed in." }]]);
  await expect.poll(() => box.value).toBe("Then the docs. ");
  useShellStore.getState().abandonRecording();
  root.unmount();
  host.remove();
});
