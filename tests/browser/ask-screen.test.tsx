import * as m from "@shared/i18n/messages.generated";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { AskScreen } from "../../src/renderer/src/app/AskScreen";
import { useShellStore } from "../../src/renderer/src/app/store";

// The Ask a question screen (docs/ask.md): it sends only where the main
// message field would, and shows an answer only to the question it sent.

const bridge = window as unknown as { infinitary?: unknown };
const before = bridge.infinitary;
const initial = useShellStore.getState();
let unmount: (() => void) | undefined;

afterEach(() => {
  unmount?.();
  unmount = undefined;
  bridge.infinitary = before;
  useShellStore.setState(initial, true);
});

function open() {
  const send = vi.fn(async (_text: string) => ({ ok: true }));
  bridge.infinitary = { conversation: { send } };
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  flushSync(() => root.render(<AskScreen />));
  unmount = () => {
    root.unmount();
    mount.remove();
  };
  const button = () => mount.querySelector<HTMLButtonElement>("[data-ask-send]");
  return { send, mount, button };
}

const turn = (text: string) =>
  useShellStore.getState().applyEvent({ type: "user_turn", text } as never);
const reply = (text: string) =>
  useShellStore.getState().applyEvent({ type: "firstmate_reply", text } as never);

async function ask(page: ReturnType<typeof open>, text: string) {
  const field = page.mount.querySelector<HTMLTextAreaElement>("[data-ask-field]");
  if (!field) throw new Error("no field");
  await userEvent.fill(field, text);
  await userEvent.click(page.button() as HTMLButtonElement);
}

test("Send is held with the reason while the first run is not connected", async () => {
  useShellStore.setState({ firstRun: { gateOpen: true } as never });
  const page = open();
  const field = page.mount.querySelector<HTMLTextAreaElement>("[data-ask-field]");
  await userEvent.fill(field as HTMLTextAreaElement, "Hello?");
  expect(page.button()?.disabled).toBe(true);
  expect(page.mount.textContent).toContain(m.shellMainMessageConnectFirst());
  expect(page.send).not.toHaveBeenCalled();
});

test("Send is held with the reason while a recording runs", async () => {
  useShellStore.setState({ recording: true });
  const page = open();
  const field = page.mount.querySelector<HTMLTextAreaElement>("[data-ask-field]");
  await userEvent.fill(field as HTMLTextAreaElement, "Hello?");
  expect(page.button()?.disabled).toBe(true);
  expect(page.mount.textContent).toContain(m.shellMainMessageRecording());
});

test("Send is held when Can control is turned off while Ask is open", async () => {
  const page = open();
  const field = page.mount.querySelector<HTMLTextAreaElement>("[data-ask-field]");
  await userEvent.fill(field as HTMLTextAreaElement, "Hello?");
  expect(page.button()?.disabled).toBe(false);
  flushSync(() => useShellStore.setState({ thisMac: { role: "view", controlOff: true } as never }));
  expect(page.button()?.disabled).toBe(true);
  expect(page.mount.textContent).toContain(m.refuseFirstMateCannotControl());
});

test("asking the same question twice does not show the first reply as the second answer", async () => {
  const page = open();
  await ask(page, "What time is it?");
  expect(page.send).toHaveBeenCalledTimes(1);
  flushSync(() => turn("What time is it?"));
  flushSync(() => reply("Noon."));
  await expect.poll(() => page.mount.querySelector("[data-ask-reply]")?.textContent).toBe("Noon.");

  await ask(page, "What time is it?");
  expect(page.send).toHaveBeenCalledTimes(2);
  expect(page.mount.querySelector("[data-ask-reply]")).toBeNull();
  expect(page.mount.textContent).toContain(m.shellAskWaiting());

  flushSync(() => turn("What time is it?"));
  flushSync(() => reply("Five past noon."));
  await expect
    .poll(() => page.mount.querySelector("[data-ask-reply]")?.textContent)
    .toBe("Five past noon.");
});
