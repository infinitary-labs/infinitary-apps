import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import { clearPhoneCards } from "./phoneCrewCards";

/** The part's long card, which scrolls on every phone and has a thread to turn to, and the card beside it. */
const LONG = "The harbour pilot asks for a later tide";
const OTHER = "The lamp on the north pier is out";
/** A task whose crewmate has finished a turn, so its box takes the next message. */
const TASK = { id: "phone-dictation-task", title: "Redraw the harbour entrances" };
const PART =
  "The pilot can bring the survey boat in on the evening tide, two hours later than planned.";
const PARAGRAPHS = [
  "The morning tide leaves half a metre under the keel, which the pilot calls too little with the wind from the west.",
  "The evening tide leaves a metre and a half, and the wind is forecast to drop by then.",
  "The crew would wait at the outer buoy, where the boat can lie at anchor for the afternoon.",
  "The quay is free from six, and the crane crew has agreed to stay until eight.",
  "The survey itself takes an hour and can start in the dark, since its instruments need no light.",
  "The harbour office keeps the berth until midnight at no extra cost.",
  "If the boat comes in on the morning tide, the pilot asks for a tug to stand by.",
  "The tug is booked by another ship until noon, so it would come from the next harbour.",
  "Nothing else in the plan moves with either choice.",
];

/**
 * The computer's side of the dictation part (scripts/phone-test-plan.ts; docs/composer.md, "Words spoken on a phone"):
 * its speech helper's stand-in, which writes the words the journey set last, whatever sound it gets. So the part shows
 * what the phone keeps, sends and draws, never how well speech is understood. Until `dictation-ready` this computer has
 * no helper, as on every other part.
 */
export function phoneDictationStandIn() {
  let here = false;
  let words = "";
  let holds = false;
  let pieces = 0;
  let warmed = 0;
  const held: (() => void)[] = [];
  let card = "";
  const state = () => ({ pieces, warmed, held: held.length });
  const release = () => {
    holds = false;
    for (const answer of held.splice(0)) answer();
  };
  const switched = (core: Core, enabled: boolean) =>
    core.dispatch("inf:settings:dictation:set", [{ enabled, key: "AltRight" }]);
  return {
    voice: {
      modelReady: async () => here,
      ensureModel: async () => {},
      helper: {
        place: async () => (here ? ("helper" as const) : ("none" as const)),
        warmUp: async () => {
          warmed += 1;
        },
        transcribe: async () => {
          pieces += 1;
          const said = words;
          if (holds) await new Promise<void>((answer) => held.push(answer));
          return said;
        },
      },
    },
    /** Answers one of this part's commands; undefined for any other. */
    command: async (core: Core, command: string, body: () => Promise<string>): Promise<unknown> => {
      switch (command) {
        case "GET dictation-state":
          return state();
        case "POST dictation-ready":
          here = true;
          await switched(core, true);
          return state();
        case "POST dictation-off":
          await switched(core, false);
          return state();
        case "POST dictation-on":
          await switched(core, true);
          return state();
        // What the long card's thread holds of the person's own.
        case "GET dictation-thread":
          return {
            said: core.services.supervisor.cards
              .thread(card)
              .messages.filter((line) => line.who === "captain")
              .map((line) =>
                [line.text, ...(line.notes ?? []).map((note) => note.comment)].join("\n"),
              ),
          };
        // What the next pieces say, until the journey names other words.
        case "POST dictation-says":
          words = await body();
          return state();
        // The computer takes its time over every piece until `dictation-answer`.
        case "POST dictation-hold":
          holds = true;
          return state();
        case "POST dictation-answer":
          release();
          return state();
        case "POST dictation-cards": {
          await clearPhoneCards(core);
          const { supervisor } = core.services;
          const long = supervisor.addFirstmateCard({
            id: "phone-dictation",
            title: LONG,
            body: [PART, ...PARAGRAPHS].map((words) => `<p>${words}</p>`).join(""),
            actions: [
              { id: "evening", label: "Take the evening tide", default: true },
              { id: "morning", label: "Keep the morning tide" },
            ],
          });
          card = long;
          supervisor.cards.addMessage(long, "captain", "does the berth cost more at night?");
          supervisor.cards.addMessage(
            long,
            "firstmate",
            "No, the office keeps it at no extra cost.",
          );
          supervisor.addFirstmateCard({
            id: "phone-dictation-other",
            title: OTHER,
            body: "<p>The keeper can change it tonight or on Monday.</p>",
            actions: [{ id: "tonight", label: "Tonight", default: true }],
          });
          supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
          supervisor.cards.flushBroadcast();
          seedTask(core.services.tasks, { ...TASK, status: "idle" });
          return { title: LONG, other: OTHER, part: PART, task: TASK.id };
        }
      }
    },
  };
}
