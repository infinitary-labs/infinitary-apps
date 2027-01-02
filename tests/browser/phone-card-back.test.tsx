import { sendNotesLabel } from "@shared/cardNotes";
import type { Card, CardMessage } from "@shared/cards";
import { cardVersionOf } from "@shared/cardVersion";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE, PLATFORM_ATTRIBUTE } from "@shared/platform";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { TERMINAL_HERE_OP, TERMINAL_HOME_ID } from "@shared/terminalStep";
import { expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { showCardSection } from "../../src/renderer/src/cards/cardSection";
import { deferred } from "../helpers/deferred";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import {
  barsBack,
  barsStill,
  button,
  cardEdges,
  cardTitle,
  MERGE,
  one,
  PAIRED,
  PHONE,
  paragraph,
  reading,
  rect,
  scrolledTo,
  scroller,
  WORDS,
} from "./phoneCard";
import { answerStack, bodyDrawn, inShown, shownEntry, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * From the approved plan on INF-24186, part "replies-on-the-back": on a
 * phone's screen a card's replies are on its back, as in the iPhone app
 * (docs/ios.md, "A card's thread is on its back"; docs/browser-door.md, "On a
 * phone's screen"). Which side shows after every order of events is
 * cardSide.test.ts's, and the card's own face phone-layout.test.tsx's.
 */

const TITLES = ["Alpha", "Bravo", "Charlie"];
const REPLIES = [
  "Does either rule pass a change?",
  "Yes, and the card names the rule it used.",
] as const;
const line = () => inShown("[data-thread-cue-turns]");
const lineSays = () => line().querySelector("[data-thread-cue-state]")?.textContent;
const back = () => shownEntry()?.querySelector<HTMLElement>("[data-card-back]") ?? null;
const face = () => inShown("[data-response-card]");
const cardButton = () => inShown("[data-card-turn-back]");
/** The card's sides the person can reach now: one of them, also while the card turns. */
const facing = () => [
  ...(back() && !back()?.inert ? ["back"] : []),
  ...(face().inert ? [] : ["face"]),
];
/** The turn under way, also in the moment between its halves, when the first has ended and still holds the card edge-on. */
const turns = () =>
  inShown("[data-card-surface]")
    .getAnimations()
    .filter((each) => !(each instanceof CSSTransition));
const turning = () => turns().filter((each) => each.playState === "running");
/**
 * Presses `control` and holds the turn it starts as `held` does. Nothing but the
 * page's own commit runs between the press and the hold, however slow the run.
 */
async function heldTurn(control: HTMLElement): Promise<Animation> {
  control.click();
  await Promise.resolve();
  return held();
}
/** Stops the running half turn a share of its time in. */
function held(share = 0.5): Animation {
  const [move, ...others] = turning();
  if (!move) throw new Error("The card does not turn");
  expect(others).toEqual([]);
  move.pause();
  move.currentTime = Number(move.effect?.getTiming().duration) * share;
  return move;
}
/** How much of its width the turning card shows: 1 flat, 0 edge-on. */
const width = () =>
  new DOMMatrix(window.getComputedStyle(inShown("[data-card-surface]")).transform).m11;
const cue = () => shownEntry()?.querySelector("[data-thread-cue-turns]");
/** The card stands still on `side`, with nothing left of the other one to draw over it. */
async function turnedTo(side: "back" | "face"): Promise<void> {
  await expect.poll(facing).toEqual([side]);
  await expect.poll(() => turns().length).toBe(0);
  await expect
    .poll(() => window.getComputedStyle(side === "back" ? face() : (cue() ?? face())).opacity)
    .toBe(side === "back" ? "0" : "1");
  await stageAtRest();
}
/** What stands on a side, and where; what the reply box holds left it as it was sent. */
const standsOn = (side: "back" | "face") =>
  [
    ...(side === "back" ? inShown("[data-card-back]") : face()).querySelectorAll<HTMLElement>(
      "[data-thread-message], .inf-queued-note, [data-thread-working], [data-thread-cue], [data-card-reply], [data-card-actions], [data-card-actions] button",
    ),
  ].map((each) => {
    const { top, bottom } = each.getBoundingClientRect();
    const what = each.matches("[data-card-reply]") ? "the reply box" : each.textContent;
    return { what, top, bottom };
  });
/** `turn` turns the card from `side`, which keeps all it holds, in its place, until the card stands edge-on. */
async function keepsUntilEdgeOn(side: "back" | "face", turn: () => void): Promise<void> {
  await stageAtRest();
  const before = standsOn(side);
  // Long enough to be met under way, however late it starts.
  document.documentElement.style.setProperty("--dur-med", "20s");
  turn();
  await expect.poll(() => turning().length).toBe(1);
  const first = held(0);
  document.documentElement.style.removeProperty("--dur-med");
  expect(facing()).toEqual([side === "back" ? "face" : "back"]);
  // What the turn brought has had the time to be drawn.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const after = standsOn(side);
  expect(after.map(({ what }) => what)).toEqual(before.map(({ what }) => what));
  // A turning card rounds its parts to another half of a pixel.
  for (const [index, { what, top, bottom }] of after.entries()) {
    expect(Math.abs(top - (before[index]?.top ?? 0)), what).toBeLessThan(1);
    expect(Math.abs(bottom - (before[index]?.bottom ?? 0)), what).toBeLessThan(1);
  }
  first.finish();
  await expect.poll(() => turning().filter((each) => each !== first).length).toBe(1);
  turning()[0]?.finish();
  await turnedTo(side === "back" ? "face" : "back");
}
/** The controls of that name a person can reach. A role query also finds those on an inert side. */
const reachable = (role: "button" | "textbox", name: string) =>
  page
    .getByRole(role, { name, exact: true })
    .elements()
    .filter((each) => !each.closest("[inert]"));
const replyFields = () => reachable("textbox", m.cardThreadReplyField()) as HTMLTextAreaElement[];
const question = (legend: string) =>
  `<fieldset><legend>${legend}</legend><label><input type="radio" name="${legend}" value="now" required> Now</label><label><input type="radio" name="${legend}" value="later"> Later</label></fieldset>`;
const ENDED = { by: "crewmate", at: 1_000, line: "The crewmate closed this card." } as const;
const message = (
  cardId: string,
  id: number,
  who: CardMessage["who"],
  text: string,
): CardMessage => ({
  id,
  cardId,
  who,
  text,
  at: id,
});

test("a card's replies are on its back on a phone, and only the person turns it", {
  timeout: 120_000,
}, async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "darwin");
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const home = subscribed(
    await seededHome({ titles: TITLES, merge: { title: MERGE, body: WORDS, replies: REPLIES } }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:devices:this-mac", PAIRED);
  bridge.answer("inf:cards:seen", { ok: true });
  bridge.answer("inf:card-links:card", { shareable: false, closed: false });
  const merge = (home["inf:cards:list"] as Card[]).find((card) => card.title === MERGE) as Card;
  let thread = [
    message(merge.id, 1, "captain", REPLIES[0]),
    message(merge.id, 2, "crewmate", REPLIES[1]),
  ];
  const says = (who: CardMessage["who"], text: string) => {
    thread = [...thread, message(merge.id, thread.length + 1, who, text)];
    bridge.push("inf:cards:thread", { cardId: merge.id, messages: thread });
  };
  bridge.answer("inf:cards:thread", (cardId) => ({
    cardId,
    messages: cardId === merge.id ? thread : [],
  }));
  let unsent = deferred<never>();
  bridge.answer("inf:cards:reply", (cardId, reply) => {
    if (cardId !== merge.id) return unsent.promise;
    thread = [
      ...thread,
      message(
        merge.id,
        thread.length + 1,
        "captain",
        typeof reply === "string" ? reply : (reply.text ?? ""),
      ),
    ];
    return { cardId, messages: thread };
  });
  await page.viewport(PHONE.width, PHONE.height);
  await openWindow(bridge);
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await stageAtRest();

  // Section: a card nobody wrote under has no line and no other side.
  expect(shownEntry()?.querySelector("[data-thread-cue-turns], [data-card-back]")).toBeNull();

  // Section: a first reply turns the card with its line, and refused it turns back: each side stays whole until edge-on.
  await userEvent.fill(replyFields()[0] as HTMLElement, "Is anyone there?\nOr here?\nOr there?");
  await keepsUntilEdgeOn("face", () => (reachable("button", "Chat")[0] as HTMLElement).click());
  expect(back()?.querySelectorAll("[data-thread-message]")).toHaveLength(1);
  await keepsUntilEdgeOn("back", () => unsent.reject(new Error("The home took no reply")));
  expect(back()).toBeNull();
  expect(shownEntry()?.querySelector("[data-thread-cue-turns]")).toBeNull();
  expect(replyFields().map((each) => each.value)).toEqual([
    "Is anyone there?\nOr here?\nOr there?",
  ]);

  // Section: a note it was sent with comes back once the card stands edge-on, not on the back it turns from.
  unsent = deferred<never>();
  const alone = (home["inf:cards:list"] as Card[]).find((card) => card.title === TITLES[0]) as Card;
  useShellStore.setState({
    replyNotes: {
      [alone.id]: [
        { start: 0, key: "1", kind: "Paragraph", excerpt: "Alpha", comment: "This one?", line: 1 },
      ],
    },
  });
  await expect.poll(() => reachable("button", sendNotesLabel(1))).toHaveLength(1);
  (reachable("button", sendNotesLabel(1))[0] as HTMLElement).click();
  await turnedTo("back");
  await keepsUntilEdgeOn("back", () => unsent.reject(new Error("The home took no reply")));
  expect(reachable("button", sendNotesLabel(1))).toHaveLength(1);
  await userEvent.click(button(m.uiCardStackPrevious()));
  await expect.poll(cardTitle).toBe(MERGE);
  await bodyDrawn(MERGE);
  await stageAtRest();

  // Section: one line over the reply box says who wrote last, their words and how many there are.
  const words = face().querySelector("iframe");
  expect(line().textContent).toContain(REPLIES[1]);
  expect(line().querySelector("[data-thread-cue-who]")?.textContent).toBe(
    m.cardThreadWhoCrewmate(),
  );
  expect(lineSays()).toBe(m.cardThreadMessageCount({ count: 2 }));
  expect(line().offsetHeight).toBeGreaterThanOrEqual(44);
  expect(rect("[data-thread-cue-turns]").bottom).toBeLessThanOrEqual(
    replyFields()[0]?.getBoundingClientRect().top ?? 0,
  );
  expect(shownEntry()?.querySelector("[data-thread-messages]")).toBeNull();

  // Section: a tap on it turns the card over, and the side it turns from is gone at once.
  await userEvent.click(line());
  expect(facing()).toEqual(["back"]);
  expect(replyFields()).toHaveLength(1);
  await turnedTo("back");
  const messages = () => [...(back()?.querySelectorAll("[data-thread-message]") ?? [])];
  expect(messages()).toHaveLength(2);
  const head = () => inShown("[data-card-back] [data-card-head]");
  expect(head().textContent).toContain(MERGE);
  expect(head().textContent).toContain(m.cardThreadCount({ count: "2" }));

  // Section: its foot has the reply box and the same buttons, at the card's edge, and only they can be reached.
  const names = (within: HTMLElement) =>
    [...within.querySelectorAll("[data-card-actions] button")].map((each) => each.textContent);
  expect(names(back() as HTMLElement)).toEqual(names(face()));
  const foot = () => rect("[data-card-foot-holds]");
  expect(foot().bottom).toBeCloseTo(cardEdges().bottom - 1, 0);
  const discards = reachable("button", "Discard");
  expect(discards.map((each) => back()?.contains(each))).toEqual([true]);
  const middle = rect("[data-card-back] [data-thread-messages]");
  for (let y = cardEdges().top + 6; y < cardEdges().bottom; y += 40)
    expect(
      back()?.contains(document.elementFromPoint(middle.left + middle.width / 2, y)),
      `a tap ${y} px down`,
    ).toBe(true);
  cardButton().focus();
  for (let step = 0; step < 14; step++) {
    await userEvent.tab();
    expect(face().contains(document.activeElement)).toBe(false);
  }

  // Section: Card turns it back, to the same body, never built again.
  await userEvent.click(cardButton());
  expect(facing()).toEqual(["face"]);
  await turnedTo("face");
  expect(back()).toBeNull();
  expect(face().querySelector("iframe")).toBe(words);

  // Section: a turn is two halves of --dur-med, and turned again in either one it goes back from where it stands.
  // The page's packed styles write its 360ms as .36s (scripts/browser-copy.ts).
  const whole = 360;
  document.documentElement.style.setProperty("--dur-med", ".36s");
  const first = await heldTurn(line());
  expect(first.effect?.getTiming().duration).toBe(whole / 2);
  let stood = width();
  expect(stood).toBeLessThan(1);
  cardButton().click();
  await Promise.resolve();
  expect(facing()).toEqual(["face"]);
  expect(turning()).toEqual([first]);
  expect(width()).toBeCloseTo(stood, 2);
  // A reversed animation keeps its old rate until the browser has started it again.
  await first.ready;
  expect(first.playbackRate).toBe(-1);
  await turnedTo("face");
  expect(back()).toBeNull();
  const opening = await heldTurn(line());
  await new Promise<void>((resolve) => {
    opening.addEventListener("finish", () => resolve(), { once: true });
    opening.finish();
  });
  // Early in the second half, whose ease-out has it nearly flat by its middle.
  expect(held(0.1).effect?.getTiming().duration).toBe(whole / 2);
  stood = width();
  expect(stood).toBeLessThan(0.9);
  cardButton().click();
  await Promise.resolve();
  expect(facing()).toEqual(["face"]);
  expect(width()).toBeCloseTo(stood, 2);
  await turnedTo("face");
  expect(back()).toBeNull();
  document.documentElement.style.removeProperty("--dur-med");

  // Section: a reply that lands marks the line and never turns the card; the back shows it, and then nothing is new.
  says("crewmate", "Both rules are read whole now.");
  await expect.poll(lineSays).toBe(m.cardThreadNewCount({ count: "1" }));
  says("crewmate", "The card says which one it used.");
  await expect.poll(lineSays).toBe(m.cardThreadNewCount({ count: "2" }));
  expect(line().textContent).toContain("The card says which one it used.");
  expect(line().querySelector("[data-thread-cue-dot]")).not.toBeNull();
  expect(facing()).toEqual(["face"]);

  // Section: the front it turns from keeps its line as it stood, what is new on it included.
  await keepsUntilEdgeOn("face", () => line().click());
  await userEvent.click(cardButton());
  await turnedTo("face");

  // Section: by key: the thread's key turns it over and back, and so do Enter on the line and on Card.
  const threadKey = () => bridge.push("inf:keyboard:command", { command: "cards.thread" });
  (document.activeElement as HTMLElement | null)?.blur();
  threadKey();
  await turnedTo("back");
  expect(messages()).toHaveLength(4);
  expect(document.activeElement).toBe(cardButton());
  await userEvent.keyboard("{Enter}");
  await turnedTo("face");
  expect(document.activeElement).toBe(line());
  expect(lineSays()).toBe(m.cardThreadMessageCount({ count: 4 }));
  await userEvent.keyboard("{Enter}");
  await turnedTo("back");
  threadKey();
  await turnedTo("face");

  // Section: the line says that the author is working, and the back shows it at the foot of the messages.
  const mate = (activity: "running" | "idle") => {
    if (!merge.taskId) throw new Error("The merge card names no task");
    bridge.push("inf:event", {
      type: "task_changed",
      taskId: merge.taskId,
      key: "",
      kind: "work",
      status: "active",
      from: "active",
      activity,
      closedReason: null,
      seq: 1_000,
    });
  };
  mate("running");
  await expect.poll(lineSays).toBe(m.cardThreadWorking());
  expect(line().getAttribute("aria-label")).toBe(m.cardThreadCueWorking());
  expect(line().querySelector("[data-thread-cue-spinner]")).not.toBeNull();
  await userEvent.click(line());
  await turnedTo("back");
  expect(back()?.querySelector("[data-thread-working]")).not.toBeNull();
  // Turned from while it works: the back keeps the working row, its buttons and its reply box.
  await keepsUntilEdgeOn("back", () => cardButton().click());
  await userEvent.click(line());
  await turnedTo("back");
  mate("idle");
  await expect.poll(() => back()?.querySelector("[data-thread-working]")).toBeNull();
  await userEvent.click(cardButton());
  await turnedTo("face");
  expect(lineSays()).toBe(m.cardThreadMessageCount({ count: 4 }));

  // Section: one draft serves both sides, the field keeps the caret through a turn, and each side its reading place.
  await scrolledTo(0);
  await scrolledTo(500);
  await barsBack();
  const readAt = scroller().scrollTop;
  await userEvent.fill(replyFields()[0] as HTMLElement, "Half a thought");
  const draftAt = scroller().scrollTop;
  threadKey();
  await turnedTo("back");
  expect(replyFields().map((each) => each.value)).toEqual(["Half a thought"]);
  expect(document.activeElement).toBe(replyFields()[0]);
  await userEvent.keyboard(" and the rest");
  threadKey();
  await turnedTo("face");
  expect(replyFields().map((each) => each.value)).toEqual(["Half a thought and the rest"]);
  expect(scroller().scrollTop).toBe(draftAt);
  expect(readAt).toBeGreaterThan(0);

  // Section: a reply sent from the face turns the card to show its line, and one from the back stays there.
  // It is several lines long and the home answers at once, while the card still turns.
  const sent = () => messages().at(-1)?.textContent;
  await userEvent.fill(replyFields()[0] as HTMLElement, "Half a thought\nand\nthe rest");
  await keepsUntilEdgeOn("face", () => {
    (reachable("button", "Chat")[0] as HTMLElement).click();
  });
  expect(sent()).toContain("the rest");
  expect(replyFields().map((each) => each.value)).toEqual([""]);
  await userEvent.fill(replyFields()[0] as HTMLElement, "One more");
  await userEvent.keyboard("{Enter}");
  await expect.poll(sent).toContain("One more");
  await turnedTo("back");

  // Section: a revision leaves the back showing and marks Card, until Card shows it.
  expect(cardButton().textContent).toBe(m.cardThreadCard());
  const cards = home["inf:cards:list"] as Card[];
  bridge.push(
    "inf:cards",
    cards.map((card) =>
      card.id === merge.id
        ? { ...card, offerId: `${card.offerId}-revised`, body: `${paragraph(99)}${WORDS}` }
        : card,
    ),
  );
  await expect
    .poll(() => cardButton().textContent)
    .toBe(`${m.cardThreadCard()}${m.cardThreadCardUpdated()}`);
  expect(facing()).toEqual(["back"]);

  // Section: on a long back the bars step aside by the same rule, and the reply box stays at the card's edge.
  const end = () => scroller().scrollHeight - scroller().clientHeight;
  // It follows its newest message while read at its foot. Together they would open at the first of them.
  for (let index = 0; index < 8; index++) {
    says("crewmate", "The reading keeps each rule whole. ".repeat(8));
    await expect.poll(() => messages().length).toBe(7 + index);
    await expect.poll(() => end() - scroller().scrollTop).toBeLessThan(2);
  }
  await stageAtRest();
  // A field being typed in holds the bars shown.
  (document.activeElement as HTMLElement | null)?.blur();
  await scrolledTo(0);
  await barsStill();
  expect(reading()).toBe(false);
  const atRest = cardEdges();
  await scrolledTo(4);
  await scrolledTo(300);
  await barsStill();
  expect(reading()).toBe(true);
  expect(one(".phone-top").getBoundingClientRect().bottom).toBeLessThanOrEqual(0);
  expect(cardEdges().bottom).toBeGreaterThan(atRest.bottom + 20);
  expect(foot().bottom).toBeCloseTo(cardEdges().bottom - 1, 0);
  const box = replyFields()[0]?.getBoundingClientRect();
  expect(box?.bottom).toBeLessThan(window.innerHeight);
  await barsBack();
  const threadAt = scroller().scrollTop;
  expect(threadAt).toBe(300);

  // Section: Card shows the revised card, and the back is where it was left, its jump down over the messages.
  await userEvent.click(cardButton());
  await turnedTo("face");
  await bodyDrawn(MERGE);
  await userEvent.click(button("Chat"));
  await turnedTo("back");
  expect(cardButton().textContent).toBe(m.cardThreadCard());
  expect(document.activeElement).toBe(replyFields()[0]);
  expect(scroller().scrollTop).toBe(threadAt);
  await userEvent.click(inShown("[data-thread-jump]"));
  await expect.poll(() => end() - scroller().scrollTop).toBeLessThan(2);
  await expect.poll(() => shownEntry()?.querySelector("[data-thread-jump]")).toBeNull();

  // Section: a card paged away and back keeps its side.
  await userEvent.click(button(m.uiCardStackNext()));
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await stageAtRest();
  await userEvent.click(button(m.uiCardStackPrevious()));
  await expect.poll(cardTitle).toBe(MERGE);
  await turnedTo("back");

  // Section: what asks for an answer from the back shows the face first: the held default, and the footer's steps.
  const standing = cards.find((card) => card.id === merge.id) as Card;
  const revised = (offer: string, change: Partial<Card>) =>
    bridge.push(
      "inf:cards",
      cards.map((card) =>
        card.id === merge.id
          ? { ...standing, offerId: `${standing.offerId}-${offer}`, ...change }
          : card,
      ),
    );
  revised("asking", {
    body: `${WORDS}${["When?", "Where?"].map(question).join("")}`,
  });
  const unanswered = () =>
    shownEntry()?.querySelector<HTMLElement>(
      "[data-card-back] [data-card-questions] [data-card-answers]",
    ) ?? null;
  await expect.poll(unanswered).not.toBeNull();
  for (const press of [
    () => inShown('[data-card-back] [data-card-question-step="next"]'),
    () => unanswered() as HTMLElement,
    () => inShown("[data-card-back] [data-card-action-default]"),
  ]) {
    if (!back()) await userEvent.click(button("Chat"));
    await turnedTo("back");
    // Pressed as an element: the browser's tool waits for a held button to be released.
    press().click();
    await turnedTo("face");
  }
  // The held default also moves focus into the body, to the question.
  await expect.poll(() => document.activeElement).toBe(face().querySelector("iframe"));

  // Section: a question's step and Go to a section find their place on a card that stands edge-on as on a flat one.
  const body = face().querySelector("[data-card-body]") as HTMLElement;
  const asking = useShellStore.getState().cards.find((each) => each.id === merge.id) as Card;
  for (const show of [
    () => inShown('[data-card-back] [data-card-question-step="next"]').click(),
    () =>
      void showCardSection({
        cardId: merge.id,
        version: cardVersionOf(asking),
        section: { kind: "question", name: "Where?", nth: 1, of: 1 },
      }),
  ]) {
    await userEvent.click(button("Chat"));
    await turnedTo("back");
    show();
    const turn = held(0.98);
    expect(width()).toBeLessThan(0.1);
    // The face comes back at its reading place, by the questions: the move starts from the top.
    body.scrollTop = 0;
    await expect
      .poll(() => body.scrollTop / (body.scrollHeight - body.clientHeight))
      .toBeGreaterThan(0.5);
    turn.play();
    await turnedTo("face");
  }

  // Section: Run here opens its terminal on the face, with the keyboard in it.
  bridge.answer("inf:keyboard:terminal", { ok: true });
  const step = { task: "step", generation: 1, command: "true" };
  const computers = [{ id: TERMINAL_HOME_ID, name: "This Mac" }];
  const arg = JSON.stringify({ ...step, computers });
  const here = { kind: "host", op: TERMINAL_HERE_OP, arg } as const;
  revised("step", { actions: [{ id: "here", label: "Run here", effect: here }] });
  await userEvent.click(line());
  await turnedTo("back");
  await expect.poll(() => reachable("button", "Run here")).toHaveLength(1);
  (reachable("button", "Run here")[0] as HTMLElement).click();
  await turnedTo("face");
  const terminal = () => face().querySelector("[data-step-terminal]");
  await expect.poll(() => terminal()?.contains(document.activeElement)).toBe(true);
  (reachable("button", m.cardTerminalClose())[0] as HTMLElement).click();
  await expect.poll(terminal).toBeNull();

  // Section: an ended card's line and its back count the same lines, its app line included.
  revised("ended", { ended: ENDED });
  const all = thread.length + 1;
  await expect.poll(lineSays).toBe(m.cardThreadMessageCount({ count: all }));
  await userEvent.click(line());
  await turnedTo("back");
  expect(head().textContent).toContain(m.cardThreadCount({ count: String(all) }));

  // Section: with motion reduced a turn is a cut.
  await commands.emulateReducedMotion("reduce");
  await userEvent.click(cardButton());
  expect(turning()).toHaveLength(0);
  expect(back()).toBeNull();
  await commands.emulateReducedMotion("no-preference");

  // Section: an answered card keeps its thread on its back, with no reply box there.
  const { offerId, lifecycleId, createdAt, status, taskId, ...kept } = merge;
  void [offerId, lifecycleId, createdAt, status];
  bridge.answer("inf:cards:past", (id) => ({
    id,
    ...(taskId ? { taskId } : {}),
    author: kept.author,
    title: kept.title,
    meta: kept.meta,
    body: kept.body,
    actions: kept.actions.map(({ id, label }) => ({ id, label })),
    ending: { how: "chose", at: 1, actionId: "review", by: "captain" },
    answers: [],
    messages: id === "answered" ? thread.slice(0, 2) : [],
  }));
  const openPast = async (id: string) => {
    useShellStore.getState().openPastCard(id);
    await expect.poll(() => shownEntry()?.querySelector(`[data-past-card="${id}"]`)).not.toBeNull();
    await stageAtRest();
  };
  await openPast("answered-silently");
  expect(shownEntry()?.querySelector("[data-thread-cue-turns]")).toBeNull();
  await openPast("answered");
  expect(line().textContent).toContain(REPLIES[1]);
  await userEvent.click(line());
  await turnedTo("back");
  expect(messages()).toHaveLength(2);
  expect(replyFields()).toHaveLength(0);
  expect(back()?.querySelector("[data-card-foot]")).toBeNull();
  threadKey();
  await turnedTo("face");

  // Section: from 960 wide the thread stands beside the card, and no card has a back.
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await expect.poll(() => document.querySelector("[data-phone-tab]")).toBeNull();
  await stageAtRest();
  expect(document.querySelector("[data-card-back], [data-thread-cue-turns]")).toBeNull();
  expect(inShown("[data-card-thread] [data-thread-messages]").textContent).toContain(REPLIES[1]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
