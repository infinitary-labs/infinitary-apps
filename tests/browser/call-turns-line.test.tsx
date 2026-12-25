import type { DrawnTurn, SharedCall } from "@shared/callShare";
import type { ConversationPageRequest, ConversationRound } from "@shared/conversation";
import * as m from "@shared/i18n/messages.generated";
import type { CallTurn } from "@shared/liveVoice";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Intent: INF-15922's approved plan, "Open turns: one bubble and one line
 * per exchange", rules 1 to 6, 8 and 10 (docs/live-voice/the-words.md).
 * Fixture: one exchange of a call as the page holding it tells the window -
 * a request too long for its line, said in growing and corrected pieces, sent,
 * added to before its answer, then answered - with the record's own events
 * and pages between. Failure: the bubble's element is replaced or a second
 * round shows, the newest words are out of sight while more arrive, a
 * settled line is cut part way through a word, dim and settled ink are the
 * same, words are read out before they settle or twice, or the conversation
 * draws the turn's two messages as two bubbles.
 */

const KEY = "call-1.1";
const REQUEST =
  "Go through what is waiting on me this morning and tell me which card I should answer first, then show me the next important card";
const ADDED = "and put the release on top";
const REPLY = "Three cards wait for you. The first is the release plan.";

const turnOf = (over: Partial<CallTurn>): CallTurn => ({
  key: KEY,
  words: [],
  requests: [],
  presses: [],
  hearing: false,
  working: false,
  ...over,
});

const words = (text: string, over: Partial<CallTurn["words"][number]> = {}) => ({
  id: "i1",
  text,
  settled: true,
  sent: false,
  ...over,
});

const shared = (turn: CallTurn, said = ""): SharedCall => ({
  callId: "call-1",
  state: "live",
  liveSince: Date.now(),
  muted: false,
  heldOpen: false,
  working: turn.working ? 1 : 0,
  turns: [{ turn, after: 0, openedAt: Date.now(), heard: true, said } satisfies DrawnTurn],
  armed: null,
});

const strip = "[data-last-turn] [data-round]:not([data-outgoing])";
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const you = () => find(`${strip} [data-last-turn-bubble="you"]`);
const line = (who: "you" | "firstmate") =>
  find(`${strip} [data-last-turn-bubble="${who}"] [data-last-turn-words]`);
const text = (who: "you" | "firstmate") => line(who)?.textContent ?? null;

/** Where a line's last or first character stands against the box that shows it. */
function inSight(node: HTMLElement, end: "first" | "last"): boolean {
  const range = document.createRange();
  range.selectNodeContents(node);
  const run = range.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  return end === "last" ? run.right <= box.right + 1 : run.left >= box.left - 1;
}

/** Every text the page's live regions held, in order, from now on. */
function readOut(): { texts: string[]; stop: () => void } {
  const texts: string[] = [];
  const watch = new MutationObserver((changes) => {
    for (const change of changes) {
      const node = change.target instanceof Element ? change.target : change.target.parentElement;
      const region = node?.closest("[data-last-turn] [role='status']");
      const now = region?.textContent?.trim();
      if (now) texts.push(now);
    }
  });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  return { texts, stop: () => watch.disconnect() };
}

test("a call's turn is one bubble and one line from its first sound to its answer, on the strip and in the conversation", async () => {
  let rounds: ConversationRound[] = [];
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:call:shown", { shown: true });
  bridge.answer("inf:conversation:thread", (request?: ConversationPageRequest) => ({
    rounds: rounds.slice(0, request?.limit ?? rounds.length),
    more: false,
  }));
  await openSize();
  await openWindow(bridge);
  const heard = readOut();
  const tell = (turn: CallTurn, said?: string) =>
    bridge.push("inf:call:shared", shared(turn, said));

  // Section: the bubble opens with the spoken mark alone.
  tell(turnOf({ hearing: true }));
  await expect.poll(you).not.toBeNull();
  const bubble = you();
  expect(bubble?.textContent).toBe("");
  expect(bubble?.querySelector("[data-hearing]")?.getAttribute("aria-label")).toBe(
    m.uiCallSpoken(),
  );

  // Section: words draw as they arrive, a correction in place, dim, the newest in sight.
  tell(turnOf({ hearing: true, words: [words("Go through what is wetting", { settled: false })] }));
  await expect.poll(() => text("you")).toBe("Go through what is wetting");
  expect(line("you")?.hasAttribute("data-cut-start")).toBe(false);
  tell(turnOf({ hearing: true, words: [words(REQUEST, { settled: false })] }));
  await expect.poll(() => text("you")).toBe(REQUEST);
  await expect.poll(() => line("you")?.hasAttribute("data-cut-start")).toBe(true);
  expect(inSight(line("you") as HTMLElement, "last"), "the newest word is in sight").toBe(true);
  const inkOf = (node: Element | null | undefined) => node && getComputedStyle(node).color;
  const dim = inkOf(line("you")?.querySelector("[data-dim]"));
  expect(dim).toBeTruthy();

  // Section: the request goes; the same bubble settles, at its start, in the round's ink.
  const requests = [{ id: "r1", ask: "ask-1", text: `${REQUEST}.`, open: true }];
  const sent = turnOf({ words: [words(REQUEST, { sent: true })], requests, working: true });
  tell(sent);
  await expect.poll(() => line("you")?.classList.contains("arriving")).toBe(false);
  expect(text("you")).toBe(`${REQUEST}.`);
  expect(inSight(line("you") as HTMLElement, "first"), "the first word is in sight").toBe(true);
  expect(line("you")?.querySelector("[data-dim]")).toBeNull();
  expect(inkOf(line("you")?.firstElementChild)).not.toBe(dim);
  await expect.poll(() => text("firstmate")).toBe(m.shellLastTurnWorking());

  // Section: the message is recorded; it is the same round.
  const at = Date.now();
  const asked = (n: number, said: string, reply: string | null): ConversationRound => ({
    id: `a:000000000000000000${n}`,
    at: at + n,
    kind: "message",
    you: said,
    reply: reply === null ? null : { text: reply, eligibility: "completed" },
    spoken: true,
    callTurn: KEY,
  });
  rounds = [asked(1, `${REQUEST}.`, null)];
  const recorded = (n: number, said: string) =>
    bridge.push("inf:event", {
      type: "user_turn",
      text: said,
      askId: `ask-${n}`,
      sentAt: at + n,
      spoken: true,
      callTurn: KEY,
    });
  recorded(1, `${REQUEST}.`);
  await expect.poll(() => bridge.requests("inf:conversation:thread").length).toBeGreaterThan(1);
  expect(document.querySelectorAll(strip)).toHaveLength(1);
  expect(you()).toBe(bubble);

  // Section: words added before the answer join it, dim, and their request settles them.
  tell({ ...sent, words: [...sent.words, words(ADDED, { id: "i2" })] });
  await expect.poll(() => text("you")).toBe(`${REQUEST}. ${ADDED}`);
  expect(line("you")?.querySelector("[data-dim]")?.textContent).toBe(` ${ADDED}`);
  expect(text("firstmate")).toBe(m.shellLastTurnWorking());
  const both = turnOf({
    words: [...sent.words, words(ADDED, { id: "i2", sent: true })],
    requests: [...requests, { id: "r2", ask: "ask-2", text: `${ADDED}.`, open: true }],
    working: true,
  });
  tell(both);
  rounds = [asked(2, `${ADDED}.`, null), ...rounds];
  recorded(2, `${ADDED}.`);
  await expect.poll(() => line("you")?.querySelector("[data-dim]")).toBeNull();

  // Section: the answer lands on the same line, and nothing was replaced on the way.
  rounds = [asked(2, `${ADDED}.`, REPLY), asked(1, `${REQUEST}.`, null)];
  bridge.push("inf:event", {
    type: "firstmate_reply",
    askId: "ask-2",
    text: REPLY,
    eligibility: "completed",
  });
  tell({
    ...both,
    requests: both.requests.map((request) => ({ ...request, open: false })),
    working: false,
    answer: REPLY,
    closed: "answered",
  });
  await expect.poll(() => text("firstmate")).toBe(REPLY);
  expect(document.querySelectorAll(strip)).toHaveLength(1);
  expect(you()).toBe(bubble);

  // Section: each settled text was read out once, what was added alone, and no word before it settled.
  await expect.poll(() => heard.texts).toEqual([`${REQUEST}.`, `${ADDED}.`, REPLY]);
  heard.stop();

  // Section: the call ends; the conversation, opened by keyboard, holds one bubble for the turn.
  bridge.push("inf:call:shared", null);
  const reply = find(`${strip} button[data-last-turn-bubble="firstmate"]`);
  reply?.focus();
  expect(document.activeElement).toBe(reply);
  await userEvent.keyboard("{Enter}");
  const bubbles = () =>
    [...document.querySelectorAll("[data-conversation-you]")].map((node) => node.textContent);
  await expect.poll(bubbles).toEqual([`${REQUEST}. ${ADDED}.`]);
  expect(find("[data-last-turn]"), "never drawn twice").toBeNull();
});

test("the voice's words follow its sound with their newest in sight, and keep the last one heard when cut", async () => {
  const text36 =
    "All calm here. Three tasks are running, two are done since breakfast, and nothing at all waits on you but the release card and the plan for the new message box";
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:call:shown", { shown: true });
  await openSize();
  await openWindow(bridge);
  const voice = { reply: "r1", text: text36 };
  const asked = [words("How are you today?")];
  const tell = (said: string, ended?: "cut") =>
    bridge.push(
      "inf:call:shared",
      shared(turnOf({ words: asked, voice: { ...voice, ...(ended ? { ended } : {}) } }), said),
    );
  tell("All calm");
  await expect.poll(() => text("firstmate")).toBe("All calm");
  const heard = text36.slice(0, text36.indexOf(" and the plan"));
  tell(heard);
  await expect.poll(() => text("firstmate")).toBe(heard);
  await expect.poll(() => line("firstmate")?.hasAttribute("data-cut-start")).toBe(true);
  expect(inSight(line("firstmate") as HTMLElement, "last")).toBe(true);
  tell(heard, "cut");
  await expect.poll(() => line("firstmate")?.classList.contains("arriving")).toBe(false);
  expect(text("firstmate")).toBe(heard);
  expect(inSight(line("firstmate") as HTMLElement, "first")).toBe(true);
});
