import { describe, expect, it } from "vitest";
import {
  crewCard,
  decodeContext,
  fakeClockEachTest,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { noticeCard } from "./answerDelivery";

fakeClockEachTest();

const again = [false, true];
const sent = [undefined, "opened", "gone"].flatMap((record) =>
  [undefined, "crew", "question", "note"].flatMap((view) =>
    again.flatMap((past) => again.map((again) => ({ record, view, past, again, reply: false }))),
  ),
);
const replied = ["question", "note"].flatMap((view) =>
  again.map((again) => ({ record: undefined, view, past: false, again, reply: true })),
);

/**
 * The first mate is told a message is about a task only when the captain opened that task, its record
 * or a past card of it, or wrote the message in the thread of its card; a card only in view never makes
 * its task the topic, whether the message is new or sent again. Where a message nothing else claims is filed does not depend on it. Every combination
 * of an open record, a card in view, a past card and a second sending runs on the real first mate, and
 * so does a reply on each kind of the first mate's cards.
 */
describe("what a message is said to be about", () => {
  it.each([...sent, ...replied])(
    "record $record, card in view $view, past card $past, reply on it $reply, sent again $again",
    async ({ record, view, past, again, reply }) => {
      const { agent, session, specs, supervisor, tasks } = setup({
        seedTasks: [
          { id: "opened", title: "Chart the reef", status: "idle" },
          { id: "seen", title: "Paint the hull", status: "idle" },
          { id: "read", title: "Mend the sail", status: "idle" },
        ],
        seedCards: [crewCard("card-seen", "seen", "Hull painted", "Two coats.")],
      });
      supervisor.cards.put(crewCard("card-read", "read", "Sail mended", "One patch."));
      supervisor.cards.close("card-read", { kind: "crewmate", taskId: "read" });
      const shown = {
        crew: () => "card-seen",
        question: () => {
          const title = "Which port first?";
          const cardId = supervisor.addFirstmateCard({
            title,
            body: "<p>Pick one.</p>",
            actions: [{ id: "north", label: "North", default: true }],
          });
          tasks.capture.fileDecision({ id: "asked", title, cardId });
          return cardId;
        },
        note: () =>
          supervisor.addFirstmateCard({ title: "Tides", body: "<p>High at six.</p>", actions: [] }),
      };
      const visibleCardId = view && shown[view as keyof typeof shown]();
      const inView = { crew: "seen", question: "asked" }[view ?? ""];
      const opened = record === "opened" ? "opened" : past ? "read" : reply ? inView : undefined;
      const filed = opened ?? inView;

      if (reply && visibleCardId) {
        supervisor.cardActions.replyToCard(visibleCardId, "Go ahead with this");
        await tick();
      } else
        await agent.converse({
          text: "Go ahead with this",
          ...(record ? { taskId: record } : {}),
          ...(visibleCardId ? { visibleCardId } : {}),
          ...(past ? { pastCardId: "card-read" } : {}),
        });
      if (again) {
        const first = tasks.capture.listAsks()[0];
        if (!first) throw new Error("the message was not saved");
        session.emitTurnEnd("");
        session.resolveNextPrompt();
        await tick();
        const notice = noticeCard(first.id, first.text, [], { at: first.at });
        supervisor.cards.put({
          ...notice,
          author: "host",
          priority: 30,
          status: "ready",
          createdAt: Date.now(),
        });
        supervisor.cardActions.act(notice.id, "ask-again");
        await tick();
      }

      const ask = tasks.capture
        .listAsks()
        .find((one) => Boolean(one.deliveryFacts.retryOf) === again);
      expect(ask?.hintTaskId ?? undefined).toBe(filed);
      const about = decodeContext(session.prompts.at(-1) as string).about ?? "";
      const named = tasks.list().filter((task) => about.includes(`${task.key}`));
      // A reply's own turn is about the card itself; sent again, only its task is left to name.
      if (reply && !again) expect(about).toContain(`about: card ${visibleCardId} `);
      else expect(named.map((task) => task.id)).toEqual(opened ? [opened] : []);
      const openWork = toolsOf(specs).get("open_work");
      const one = (await openWork?.execute("read", { ask: ask?.id }))?.content[0]?.text ?? "";
      const list = (await openWork?.execute("list", {}))?.content[0]?.text ?? "";
      for (const read of [one, list]) {
        expect(read).toContain("Go ahead with this");
        expect(/"?pointed_at"?: ?"?(\w+)/.exec(read)?.[1]).toBe(opened);
      }
      session.emitTurnEnd("Done.");
      session.resolveNextPrompt();
      await tick();
    },
  );
});
