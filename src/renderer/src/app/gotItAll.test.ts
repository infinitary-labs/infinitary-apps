import { heldAnswerDone, noteDoneOf } from "@shared/cardLeave";
import type { Card, CardPressInput } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS } from "./pressWait";
import { listRests, stackOf } from "./stack";
import { useShellStore } from "./store";
import { card, picture, resetShell, settle, throughDoor } from "./storeTestKit";

/**
 * Issue #3258, "Clear many waiting note cards at once": its maintainers
 * welcome one press that "takes only notes about work that already merged"
 * and "leaves out threads, unsent words and anything that still needs a
 * press".
 *
 * The rule: Got it on every merge note presses a card if and only if it is a
 * note the core marked for it, it is on the stage or put aside within the
 * project focus, and nothing in this window waits unsent or on its way for it. Checked on every
 * combination of the values below, through the store's own press. Which notes
 * the core marks is `readsTogether.bounded.test.ts`'s.
 */

const focus = vi.hoisted(() => ({ on: null as string | null }));
vi.mock("./projectFocus", async (importOriginal) => {
  const { holdsBack } = await import("@shared/projectFocus");
  const projects = new Map([["task-other", "repo-other"]]);
  return {
    ...(await importOriginal<typeof import("./projectFocus")>()),
    heldProjectFocus: () => focus.on,
    focusHoldsBack: (shown: { taskId?: string }) => holdsBack(shown, focus.on, projects),
  };
});

type Case = { name: string; presses: boolean };
type CardCase = Case & { is: Partial<Card> };
type Shell = ReturnType<typeof useShellStore.getState>;
type HeldCase = Case & { holds: (id: string) => Partial<Shell> };

const PLAIN = noteDoneOf(undefined, false);
const GOT_IT = { ...PLAIN, together: true as const };

const BUTTONS: CardCase[] = [
  { name: "Got it on a merge note", presses: true, is: { noteDone: GOT_IT } },
  { name: "Got it on any other note", presses: false, is: { noteDone: PLAIN } },
  { name: "Done, closing its task", presses: false, is: { noteDone: noteDoneOf("INF-1", true) } },
  { name: "Done, its task held open", presses: false, is: { noteDone: heldAnswerDone() } },
  { name: "no button", presses: false, is: {} },
];
const PLACES: CardCase[] = [
  { name: "on the stage", presses: true, is: {} },
  { name: "put aside", presses: true, is: { minimized: true } },
  { name: "in another project", presses: false, is: { taskId: "task-other" } },
  {
    name: "put aside in another project",
    presses: false,
    is: { taskId: "task-other", minimized: true },
  },
];
const reading = (picked: number, changed: boolean) => ({
  answered: 1,
  of: 1,
  changed: picked,
  picked,
  answers: [{ name: "when", question: "When", values: ["today"], changed }],
});
const HELD: HeldCase[] = [
  { name: "nothing", presses: true, holds: () => ({}) },
  { name: "only spaces", presses: true, holds: (id) => ({ replyDrafts: { [id]: "  \n" } }) },
  {
    name: "a prefilled answer left as written",
    presses: true,
    holds: (id) => ({ cardAnswers: { [id]: reading(0, false) } }) as Partial<Shell>,
  },
  { name: "words", presses: false, holds: (id) => ({ replyDrafts: { [id]: "Which one?" } }) },
  {
    name: "a queued note",
    presses: false,
    holds: (id) => ({ replyNotes: { [id]: [{ id: "n" }] } }) as unknown as Partial<Shell>,
  },
  {
    name: "pasted text",
    presses: false,
    holds: (id) => ({ replyPastes: { [id]: [{ id: "p", text: "log" }] } }) as Partial<Shell>,
  },
  {
    name: "a file",
    presses: false,
    holds: (id) => ({ replyFiles: { [id]: [{ id: "f" }] } }) as unknown as Partial<Shell>,
  },
  { name: "a picture", presses: false, holds: (id) => ({ replyImages: { [id]: [picture("i")] } }) },
  {
    name: "a comment being written",
    presses: false,
    holds: (id) => ({ annotationPick: { cardId: id } }) as Partial<Shell>,
  },
  {
    name: "a pick",
    presses: false,
    holds: (id) => ({ cardAnswers: { [id]: reading(1, true) } }) as Partial<Shell>,
  },
  {
    name: "a pick from another window",
    presses: false,
    holds: (id) => ({ cardAnswers: { [id]: reading(0, true) } }) as Partial<Shell>,
  },
  {
    name: "a reply on its way",
    presses: false,
    holds: (id) => ({ sendingReplies: { [id]: true } }),
  },
  {
    name: "a press on its way",
    presses: false,
    holds: (id) => ({ pendingCardActions: { [id]: { actionId: "note-done" } } }),
  },
];

const noteDone = vi.fn(async (_id: string, _submission?: unknown, _words?: unknown) => ({
  ok: true as const,
}));
const shell = () => useShellStore.getState();
const stack = () => stackOf(shell()).map((entry) => entry.id);
/** The press, and its wait for Undo ended as a closing window ends it: everything is sent at once. */
const pressAndSend = async (input?: CardPressInput) => {
  const pressed = shell().pressEveryGotIt(input);
  void shell().letPressGo();
  await pressed;
};
/** Every order of the stack this window draws from now on, one for each time it moves. */
const moves = () => {
  const drawn = [stack().join()];
  const stop = useShellStore.subscribe(() => {
    if (stack().join() !== drawn.at(-1)) drawn.push(stack().join());
  });
  return { drawn, stop };
};

describe("Got it on every merge note (issue #3258)", () => {
  beforeEach(() => {
    noteDone.mockClear();
    vi.stubGlobal("window", {
      infinitary: { cards: { noteDone, list: async () => [] }, app: { fence: async () => {} } },
    });
    resetShell();
  });
  afterEach(() => {
    focus.on = null;
    vi.unstubAllGlobals();
    resetShell();
  });

  it("presses exactly the marked notes that need nothing but a Got it, in every combination", async () => {
    focus.on = "repo-mine";
    const wrong: string[] = [];
    let tried = 0;
    // One window holds every card of a group, so a press also proves it leaves the others alone.
    for (const held of HELD) {
      const cards: Card[] = [];
      const expected = new Map<string, boolean>();
      for (const button of BUTTONS)
        for (const place of PLACES) {
          const parts = [button, place];
          const id = parts.map((part) => part.name).join(", ");
          cards.push(
            card({
              id,
              status: "ready",
              ...button.is,
              ...place.is,
            }),
          );
          expected.set(id, held.presses && parts.every((part) => part.presses));
        }
      resetShell();
      noteDone.mockClear();
      shell().applyCards(cards);
      const holds = cards.map((one) => held.holds(one.id));
      const merged: Record<string, unknown> = {};
      for (const [key, value] of holds.flatMap((part) => Object.entries(part)))
        merged[key] = { ...(merged[key] as object), ...(value as object) };
      // A comment is written on one card at a time, so each card takes its turn holding it.
      const rounds = merged.annotationPick ? holds : [merged];
      for (const round of rounds) {
        noteDone.mockClear();
        useShellStore.setState(round as Partial<Shell>);
        await pressAndSend();
        const pressed = new Set(noteDone.mock.calls.map(([id]) => id));
        const judged = merged.annotationPick
          ? [(round as { annotationPick: { cardId: string } }).annotationPick.cardId]
          : [...expected.keys()];
        for (const id of judged) {
          tried += 1;
          if (pressed.has(id) !== expected.get(id)) wrong.push(`${held.name}: ${id}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(tried).toBe(13 * 5 * 4);
  });

  it("sends each note its own press, once, naming the version shown and what pressed it", async () => {
    let answer: () => void = () => {};
    noteDone.mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ ok: true }))),
    );
    const version = { lifecycleId: "life-1", offerId: "offer-1" };
    shell().applyCards([card({ id: "note", status: "ready", noteDone: GOT_IT, ...version })]);
    const first = shell().pressEveryGotIt({ kind: "pointer", pointer: "mouse" });
    const again = shell().pressEveryGotIt();
    void shell().letPressGo();
    expect(noteDone.mock.calls).toEqual([
      [
        "note",
        expect.objectContaining({ ...version, input: { kind: "pointer", pointer: "mouse" } }),
        undefined,
      ],
    ]);
    answer();
    await Promise.all([first, again]);
  });

  it("keeps a refused note, saying why on it, and still closes the others", async () => {
    noteDone.mockImplementation(async (id: string) => {
      if (id === "changed") throw new Error("This card changed. Look at it again.");
      return { ok: true };
    });
    shell().applyCards([
      card({ id: "changed", status: "ready", noteDone: GOT_IT }),
      card({ id: "read", status: "ready", noteDone: GOT_IT }),
    ]);
    await pressAndSend();
    expect(noteDone.mock.calls.map(([id]) => id)).toEqual(["changed", "read"]);
    expect(shell().cardActionErrors).toEqual({ changed: "This card changed. Look at it again." });
    expect(shell().pendingCardActions).toEqual({});
  });

  // primitives/predicted-changes.md: several presses made as one are drawn in one move.
  it("moves the stage once, and a refused note comes back behind the card being read", async () => {
    const refuse = new Map<string, (error: Error) => void>();
    noteDone.mockImplementation(
      (id: string) => new Promise((_resolve, reject) => refuse.set(id, reject)),
    );
    vi.stubGlobal("window", {
      infinitary: throughDoor({ cards: { noteDone, list: async () => [] } }),
    });
    shell().applyCards([
      card({ id: "decide", status: "ready" }),
      card({ id: "read", status: "ready", noteDone: GOT_IT }),
      card({ id: "changed", status: "ready", noteDone: GOT_IT }),
    ]);
    const { drawn, stop } = moves();
    const pressed = shell().pressEveryGotIt();
    void shell().letPressGo();
    stop();
    expect(drawn).toEqual(["decide,read,changed", "decide"]);

    refuse.get("changed")?.(new Error("This card changed. Look at it again."));
    refuse.get("read")?.(new Error("This card changed. Look at it again."));
    await pressed;
    expect(stack()).toEqual(["decide", "read", "changed"]);
    expect(stack()[shell().cardIndex]).toBe("decide");
    expect(shell().pressNotice).toBeNull();
    shell().forgetCards();
  });

  // primitives/predicted-changes.md: a press that was not made says so in a
  // line above the message box when its card is not on the stage.
  it.each([
    {
      how: "refused",
      error: new Error("This card changed. Look at it again."),
      says: "This card changed. Look at it again.",
    },
    {
      how: "lost",
      error: Object.assign(new Error("The connection went."), { name: LOST_ANSWER }),
      says: m.phoneJoinUnconfirmed(),
    },
  ])("says why above the message box when a put-aside note is $how", async ({ error, says }) => {
    const cards = [
      card({ id: "decide", status: "ready" }),
      card({ id: "aside", status: "ready", noteDone: GOT_IT, minimized: true }),
    ];
    let fail: (error: Error) => void = () => {};
    noteDone.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
    vi.stubGlobal("window", {
      infinitary: throughDoor({ cards: { noteDone, list: async () => cards } }),
    });
    shell().applyCards(cards);
    const pressed = shell().pressEveryGotIt();
    void shell().letPressGo();
    expect(shell().cards.map(({ id }) => id)).toEqual(["decide"]);

    fail(error);
    await pressed;
    await settle();
    expect(shell().cards.map(({ id, minimized }) => [id, minimized])).toEqual([
      ["decide", undefined],
      ["aside", true],
    ]);
    expect(shell().pressNotice).toEqual({ card: "aside", words: says });
    shell().forgetCards();
  });

  // primitives/predicted-changes.md, "The wait before a send": one press waits once, with one Undo.
  describe("while the press waits for Undo", () => {
    const version = (id: string) => ({ lifecycleId: `life-${id}`, offerId: `offer-${id}` });
    const note = (id: string, extra: Partial<Card> = {}) =>
      card({ id, status: "ready", noteDone: GOT_IT, ...version(id), ...extra });
    const home = () => [
      note("read"),
      card({ id: "decide", status: "ready", ...version("decide") }),
      note("second"),
      note("aside", { minimized: true }),
    ];
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const sent = () => noteDone.mock.calls.map(([id]) => id);
    const aside = () => shell().cards.flatMap(({ id, minimized }) => (minimized ? [id] : []));

    beforeEach(() => {
      vi.useFakeTimers();
      noteDone.mockImplementation(async () => ({ ok: true }));
      vi.stubGlobal("window", {
        infinitary: throughDoor({ cards: { noteDone, list: async () => home() } }),
      });
      shell().applyCards(home());
    });
    afterEach(() => {
      shell().forgetCards();
      vi.useRealTimers();
    });

    it("sends nothing for 4 seconds, then every note together, and the stage moves once", async () => {
      const { drawn, stop } = moves();
      void shell().pressEveryGotIt();
      expect(shell().waitingPress?.label).toBe(m.uiCardGotItAll({ count: 3 }));
      await pass(UNDO_MS - 1);
      expect(sent()).toEqual([]);
      await pass(1);
      expect(sent()).toEqual(["read", "second", "aside"]);
      expect(shell().waitingPress).toBeNull();
      stop();
      expect(drawn).toEqual(["read,decide,second", "decide"]);
    });

    it.each(["stack", "list"] as const)(
      "brings every note back in one move with one Undo in the %s, the put-aside one put aside again",
      async (cardView) => {
        useShellStore.setState({ cardView, listOpen: false, unreadCardIds: ["second"] });
        const before = { rests: listRests(shell()), unread: shell().unreadCardIds };
        const { drawn, stop } = moves();
        const pressed = shell().pressEveryGotIt();
        expect(aside()).toEqual([]);
        await pass(UNDO_MS - 1);
        shell().undoPress();
        await pressed;
        stop();
        expect(drawn).toEqual(["read,decide,second", "decide", "read,decide,second"]);
        expect(aside()).toEqual(["aside"]);
        // The note that was shown is shown again, and only the one that was new is new.
        expect(stack()[shell().cardIndex]).toBe("read");
        expect(listRests(shell())).toBe(before.rests);
        expect(shell().unreadCardIds).toEqual(before.unread);
        expect(shell().pendingCardActions).toEqual({});
        await pass(2 * UNDO_MS);
        expect(sent()).toEqual([]);
      },
    );

    it("leaves the card being read in front when Undo brings the notes back around it", async () => {
      shell().focusCard("decide");
      void shell().pressEveryGotIt();
      shell().undoPress();
      expect(stack()).toEqual(["read", "decide", "second"]);
      expect(stack()[shell().cardIndex]).toBe("decide");
    });

    it("is sent whole by a press on another card", async () => {
      void shell().pressEveryGotIt();
      shell().pressGoesNow("decide");
      expect(sent()).toEqual(["read", "second", "aside"]);
      expect(shell().waitingPress).toBeNull();
    });

    it("lets go of a note that changed meanwhile, says why, and sends the others on time", async () => {
      void shell().pressEveryGotIt();
      await pass(1_000);
      const changed = { offerId: "offer-revised" };
      shell().applyCards(
        home().map((one) => (["second", "aside"].includes(one.id) ? { ...one, ...changed } : one)),
      );
      expect(stack()).toEqual(["decide", "second"]);
      expect(stack()[shell().cardIndex]).toBe("decide");
      expect(aside()).toEqual(["aside"]);
      const words = m.phoneCardsSwipeNotSentChanged();
      expect(shell().cardActionErrors).toEqual({ second: words, aside: words });
      // The put-aside row draws no words, so the line above the message box says them.
      expect(shell().pressNotice).toEqual({ card: "aside", words });
      expect(shell().waitingPress?.label).toBe(m.uiCardGotItAll({ count: 1 }));
      await pass(UNDO_MS - 1_000);
      expect(sent()).toEqual(["read"]);
    });
  });
});
