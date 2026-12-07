import { CARD_CHAT_LABEL, type CardMessage, type CardThread } from "@shared/cards";
import type { PanelCommand } from "@shared/keyboard";
import { keymapSnapshot, presetKeymap } from "@shared/keymap";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, inShown, SHOWN_ENTRY, shownEntry } from "./stack";
import { openSize, openWindow } from "./window";

// The captain's ask: after a chat reply under a card, focus leaves the reply
// field as Escape would, so the next key used when not typing, such as Vim's
// Shift+L, moves on to the next card instead of typing into the field.
// Without such keys the field keeps the focus (stage-reveals-reply-focus).

const CARD_ID = "lone";
const TITLE = "Plot the next leg";
const REPLY = "and the flaky retry - keep it?";

/** The shown card's reply field, read each time: the first reply moves it into the thread. */
const replyField = () => inShown("[data-card-reply] textarea") as HTMLTextAreaElement;

const sent = (text: string) =>
  [...document.querySelectorAll(`${SHOWN_ENTRY} [data-thread-message="captain"]`)].some((message) =>
    message.textContent?.includes(text),
  );

/** The shown card itself holds the focus, ringed as a key would ring it. */
const cardHoldsFocus = () => {
  const card = shownEntry();
  return card !== null && document.activeElement === card && card.matches(":focus-visible");
};

test("with Vim's keys, a reply leaves its field for the card, so Shift+L is offered as a key", async () => {
  const home = subscribed(await seededHome({ cardId: CARD_ID, title: TITLE }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  // The core records each reply and answers with the card's thread.
  const messages: CardMessage[] = [];
  bridge.answer("inf:cards:reply", (cardId, reply): CardThread => {
    const text = typeof reply === "string" ? reply : (reply.text ?? "");
    messages.push({ id: messages.length + 1, cardId, who: "captain", text, at: Date.now() });
    return { cardId, messages: [...messages] };
  });
  const vim = { saved: presetKeymap("vim"), unreadable: false };
  bridge.answer("inf:keyboard:keymap", keymapSnapshot(vim, 1));
  bridge.answer("inf:keyboard:panels", (panels) =>
    keymapSnapshot(vim, 1, panels as PanelCommand[]),
  );
  bridge.answer("inf:keyboard:offer", () => ({ ok: true as const }));
  await openSize();
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();

  const byEnter = `By Enter: ${REPLY}`;
  const bySend = `By the send control: ${REPLY}`;
  await userEvent.click(replyField());
  await userEvent.keyboard(byEnter);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => sent(byEnter)).toBe(true);
  await expect.poll(cardHoldsFocus, { message: "the shown card holds the focus" }).toBe(true);

  // Shift+L now reaches the window as a key used when not typing, which
  // pages there; the field it left stays empty.
  await userEvent.keyboard("{Shift>}L{/Shift}");
  await expect
    .poll(() =>
      bridge
        .requests("inf:keyboard:offer")
        .some(([press]) => press.key === "L" && press.shift && !press.meta && !press.ctrl),
    )
    .toBe(true);
  expect(replyField().value).toBe("");

  await userEvent.click(replyField());
  await userEvent.keyboard(bySend);
  await userEvent.click(
    page
      .elementLocator(shownEntry() as HTMLElement)
      .getByRole("button", { name: CARD_CHAT_LABEL, exact: true }),
  );
  await expect.poll(() => sent(bySend)).toBe(true);
  await expect.poll(cardHoldsFocus, { message: "the shown card holds the focus" }).toBe(true);
  expect(replyField().value).toBe("");
  expect(bridge.requests("inf:cards:reply").map(([cardId]) => cardId)).toEqual([CARD_ID, CARD_ID]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
