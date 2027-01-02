import { inLanguage } from "@shared/i18n/current";
import { isPseudoLanguage } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import { CATALOG_LANGUAGES } from "@shared/i18n/messages.generated";
import { presetKeymap } from "@shared/keymap";
import { PLATFORM_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { InstalledKeymap } from "../../src/main/keyboard";
import { PROMPT_MIN_WIDTH } from "../../src/renderer/src/app/promptGeometry";
import { useShellStore } from "../../src/renderer/src/app/store";
import { type FakeBridge, fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

/**
 * A narrow message box "shows the shorter form rather than cutting the hint
 * off mid-sentence" (docs/composer.md, "Growth and reflow"), in every
 * language the app ships. Emacs's Ctrl+X m on a Ctrl keyboard is the
 * longest key a preset gives Go to the main message.
 */
const KEY = "Ctrl+X m";

test("at the narrowest box, every language's return hint names Emacs's Ctrl+X m whole on its one line", async () => {
  await narrowestBox();

  const shown: { language: string; hint: string; width: number; room: number }[] = [];
  for (const language of CATALOG_LANGUAGES.filter((tag) => !isPseudoLanguage(tag))) {
    const forms = inLanguage(language, () => [
      m.shellPromptReturnToMessage({ key: KEY }),
      m.shellPromptReturnToMessageShort({ key: KEY }),
      m.shellPromptReturnToMessageShortest({ key: KEY }),
      m.shellPromptMessageFirstMate(),
    ]);
    useShellStore.setState({ language });
    await expect.poll(() => document.documentElement.lang).toBe(language);
    // Escape leaves the empty box for the stage, where a typed letter runs a command.
    messageBox()?.focus();
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.activeElement !== messageBox() && forms.includes(hint()))
      .toBe(true);
    shown.push({ language, hint: hint(), ...measured() });
  }
  expect(shown.filter(({ hint, width, room }) => !hint.includes(KEY) || width > room)).toEqual([]);
});

// #1129: Enter while dictated words come back sends the message once they are in, and the
// empty box says so (docs/composer.md, "Enter while the words come back").
test("at the narrowest box, every language says whole that the message sends once transcribed", async () => {
  await narrowestBox();
  useShellStore.setState({ transcribing: true, voiceField: null });
  messageBox()?.focus();
  await userEvent.keyboard("{Enter}");

  const shown: { language: string; hint: string; width: number; room: number }[] = [];
  for (const language of CATALOG_LANGUAGES.filter((tag) => !isPseudoLanguage(tag))) {
    const forms = inLanguage(language, () => [
      m.composerHintQueued({ key: "Esc" }),
      m.composerHintQueuedShort(),
    ]);
    useShellStore.setState({ language });
    await expect.poll(() => forms.includes(hint())).toBe(true);
    shown.push({ language, hint: hint(), ...measured() });
  }
  expect(shown.filter(({ width, room }) => width > room)).toEqual([]);
});

// The maintainer's review of #3149: while words come back into an empty box, Interrupt "should
// stand just before Submit, as it does with a draft", and the hint must not run under it.
test("at the narrowest box, Interrupt stands before Submit and clear of the hint while words come back, in every language", async () => {
  const bridge = await narrowestBox();
  bridge.push("inf:firstmate:turn", { turn: { id: "turn-1", offered: true } });
  useShellStore.setState({ transcribing: true, voiceField: null, queuedSend: null });
  messageBox()?.focus();

  const shown: ({ language: string; hint: string } & ReturnType<typeof gaps>)[] = [];
  const everyLanguage = async (forms: () => string[]) => {
    for (const language of CATALOG_LANGUAGES.filter((tag) => !isPseudoLanguage(tag))) {
      const expected = inLanguage(language, forms);
      useShellStore.setState({ language });
      await expect
        .poll(() => document.documentElement.lang === language && expected.includes(hint()))
        .toBe(true);
      shown.push({ language, hint: hint(), ...gaps(inLanguage(language, m.uiVoiceSubmit)) });
    }
  };
  await everyLanguage(() => [m.shellPromptTranscribing(), m.shellPromptTranscribingShort()]);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => useShellStore.getState().queuedSend).not.toBeNull();
  await everyLanguage(() => [
    m.composerHintQueued({ key: "Esc" }),
    m.composerHintQueuedShort(),
    m.shellPromptTranscribingShort(),
  ]);
  expect(
    shown.filter(({ toSubmit, toHint }) => toSubmit < 0 || toSubmit > 16 || toHint < 0),
  ).toEqual([]);
});

let opened: Promise<FakeBridge> | undefined;

/** The file's one window, on Emacs's keys, at the narrowest width the message box is drawn. */
function narrowestBox(): Promise<FakeBridge> {
  opened ??= (async () => {
    document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "linux");
    const keymap = new InstalledKeymap(
      {
        keymap: () => ({ saved: presetKeymap("emacs"), unreadable: false }),
        setKeymap: () => {},
        subscribe: () => () => {},
      },
      "ctrl",
    );
    const bridge = fakeBridge(subscribed(freshHome()));
    bridge.answer("inf:keyboard:keymap", () => keymap.current());
    bridge.answer("inf:keyboard:panels", (panels) => keymap.setPanels(panels));
    await openSize();
    await openWindow(bridge);
    await expect.poll(() => messageBox() !== null).toBe(true);
    const space = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--space-4"),
    );
    await page.viewport(PROMPT_MIN_WIDTH + 2 * space, 800);
    const dock = document.querySelector<HTMLElement>("[data-prompt-dock]");
    await expect.poll(() => dock?.getBoundingClientRect().width).toBe(PROMPT_MIN_WIDTH);
    return bridge;
  })();
  return opened;
}

function hint(): string {
  return messageBox()?.placeholder ?? "";
}

/** The hint's width in the field's own font, beside the room its one line has inside the padding. */
function measured(): { width: number; room: number } {
  const field = messageBox();
  const context = document.createElement("canvas").getContext("2d");
  if (!field || !context) throw new Error("No message box or canvas to measure the hint with");
  const style = getComputedStyle(field);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return {
    width: context.measureText(field.placeholder).width,
    room:
      field.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight),
  };
}

/** The empty space from Interrupt to Submit after it and to the centered hint before it, in reading order. */
function gaps(submitLabel: string): { toSubmit: number; toHint: number } {
  const field = messageBox();
  const row = field?.closest("[data-voice-input-text]");
  const interrupt = row?.querySelector("[data-interrupt-firstmate]")?.getBoundingClientRect();
  const submit = row?.querySelector(`[aria-label="${submitLabel}"]`)?.getBoundingClientRect();
  if (!field || !row || !interrupt || !submit)
    throw new Error("Interrupt or Submit is not in the message box's row");
  const { width, room } = measured();
  const start = field.getBoundingClientRect().left;
  const middle = start + Number.parseFloat(getComputedStyle(field).paddingLeft) + room / 2;
  return getComputedStyle(row).direction === "rtl"
    ? { toSubmit: interrupt.left - submit.right, toHint: middle - width / 2 - interrupt.right }
    : { toSubmit: submit.left - interrupt.right, toHint: interrupt.left - (middle + width / 2) };
}
