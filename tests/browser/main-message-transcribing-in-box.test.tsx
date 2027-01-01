import { FILE_WORDS } from "@shared/composer";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { transcribeFailedWords } from "../../src/renderer/src/app/composer";
import { useShellStore } from "../../src/renderer/src/app/store";
import { MAIN_FILES_KEY, useIntakeStore } from "../../src/renderer/src/attachments/intake";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { windowBox, within } from "./layout";
import { messageBox, messageBoxLocator } from "./prompt";
import { recordIntoMain, shellHeight, stopRecording, transcribingRow } from "./transcribingRow";
import { openSize, openWindow } from "./window";

/**
 * Issue #2163: with words already in the main message its placeholder is
 * hidden, so nothing said a dictation was still being transcribed. The box's
 * own foot row says so, at the height the box had while recording, until the
 * words land or the pass fails; an empty box says it in its placeholder alone.
 * A failed pass is said where it can be seen whether the box holds words or not.
 */

const failed = () =>
  useShellStore.setState({
    transcribing: false,
    voiceNotice: { kind: "error", message: transcribeFailedWords(new Error("no answer")) },
  });

function failureBreaches(): string[] {
  const line = document.querySelector<HTMLElement>('[data-voice-notice="error"]');
  const box = document.querySelector("[data-voice-input-shell]");
  if (!line || !box) return ["no failure line or message box"];
  const rect = line.getBoundingClientRect();
  return [
    ...(line.textContent?.includes(m.shellTranscribeFailed()) ? [] : ["other words"]),
    ...(line.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ? []
      : ["hidden"]),
    ...within(rect, windowBox()).map((edge) => `past ${edge}`),
    ...(rect.top >= box.getBoundingClientRect().bottom - 0.5 ? [] : ["not under the box"]),
  ];
}

/** The box's height and its field's width, which together say whether the draft re-wrapped. */
const geometry = () => `${shellHeight()}px tall, field ${messageBox()?.clientWidth}px wide`;

const DRAFT = "Please look at the failing build and";

/** The first draft of short words that wraps beside Add files, so it fits one line without it. */
async function draftAtTheWrap(): Promise<string> {
  let draft = "ab";
  await userEvent.fill(messageBoxLocator(), draft);
  const oneLine = shellHeight();
  for (let words = 0; words < 80; words += 1) {
    draft += " ab";
    await userEvent.fill(messageBoxLocator(), draft);
    if (shellHeight() > oneLine) return draft;
  }
  throw new Error("No draft of short words wrapped the message box");
}

async function recordThenStop(): Promise<[string, string]> {
  recordIntoMain();
  await expect.poll(() => messageBox()?.readOnly).toBe(true);
  const recording = geometry();
  stopRecording();
  await expect.poll(transcribingRow).toBe(m.shellPromptTranscribing());
  return [recording, geometry()];
}

test("the main message says it is transcribing in its own foot row when it holds words", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);

  stopRecording();
  await expect.poll(() => messageBox()?.placeholder).toBe(m.shellPromptTranscribing());
  expect(transcribingRow()).toBeNull();
  failed();
  await expect.poll(failureBreaches).toEqual([]);
  expect(messageBox()?.placeholder).not.toBe(m.shellPromptTranscribing());
  expect(messageBox()?.value).toBe("");
  expect(transcribingRow()).toBeNull();
  useShellStore.setState({ voiceNotice: null });
  await expect.poll(() => document.querySelector('[data-voice-notice="error"]')).toBeNull();

  for (const draft of [DRAFT, `${DRAFT}\nthen\ntell me`]) {
    await userEvent.fill(messageBoxLocator(), draft);
    expect(transcribingRow()).toBeNull();
    const [recording, transcribing] = await recordThenStop();
    expect(transcribing).toBe(recording);
    expect(messageBox()?.value).toBe(draft);

    useShellStore.setState({ inputText: `${draft} fix it`, transcribing: false });
    await expect.poll(transcribingRow).toBeNull();
  }

  // A draft at the wrap beside Add files would re-wrap if the column came and went.
  await draftAtTheWrap();
  const addFiles = page.getByRole("button", { name: FILE_WORDS.add, exact: true });
  {
    const [recording, transcribing] = await recordThenStop();
    expect(transcribing).toBe(recording);
    await expect.element(addFiles).toBeVisible();
    await expect.element(addFiles).toBeEnabled();
    useShellStore.setState({ transcribing: false });
    await expect.poll(transcribingRow).toBeNull();
  }

  // The line saying the draft replaces the last message stays while its words come back.
  useShellStore.setState({ inputText: DRAFT, replacing: "ask-1" });
  const replaces = () =>
    document.querySelector<HTMLElement>("[data-voice-input-replaces]")?.checkVisibility() ?? false;
  await expect.poll(replaces).toBe(true);
  {
    const [recording, transcribing] = await recordThenStop();
    expect(transcribing).toBe(recording);
    expect(replaces()).toBe(true);
    await userEvent.click(messageBoxLocator());
    await userEvent.keyboard("{Escape}");
    await expect.poll(replaces).toBe(false);
    expect(useShellStore.getState().replacing).toBeNull();
    expect(messageBox()?.value).toBe(DRAFT);
    useShellStore.setState({ transcribing: false });
    await expect.poll(transcribingRow).toBeNull();
  }

  // A file still being prepared takes Submit away, which would otherwise size the row.
  useShellStore.setState({ inputText: `${DRAFT}\nthen\ntell me fix it` });
  useIntakeStore.setState({
    pending: { [MAIN_FILES_KEY]: [{ id: "report", name: "report.pdf" }] },
  });
  const [recording, transcribing] = await recordThenStop();
  expect(
    document.querySelector(`[data-voice-input-foot] button[aria-label="${m.uiVoiceSubmit()}"]`),
  ).toBeNull();
  expect(transcribing).toBe(recording);
  failed();
  await expect.poll(transcribingRow).toBeNull();
  await expect.poll(failureBreaches).toEqual([]);
  expect(messageBox()?.value).toBe(`${DRAFT}\nthen\ntell me fix it`);
  useIntakeStore.setState({ pending: {} });
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
