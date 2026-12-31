import type { SpokenCall } from "../calls.ts";
import { press, putOff, readAloud, talk } from "../requests.ts";

/**
 * Words that put the card in front off, each on a card whose decline button sounds close, as on a
 * call where Grok Voice pressed "Leave it as it is" for "Let's skip this one for now.". The card
 * goes aside or the next one shows, never both. Then the choices only read aloud, which it pressed
 * "Split it in two" for, and real answers, which still press.
 */
export default {
  stack: ["backup", "search", "logs", "export", "move", "dark"],
  requests: [
    putOff("Let's skip this one for now.", "search"),
    putOff("Skip it, next one.", "logs"),
    putOff("Leave that one for later. What's next?", "export"),
    putOff("Not now.", "move"),
    press("Go back to the backup check.", { acts: ["cards.go-to"], card: "backup" }),
    readAloud("You can split it in two, or leave it as it is."),
    press("Leave it as it is.", { acts: ["card.press"], card: "backup", button: "leave" }),
    press("Show me the one about the search index.", { acts: ["cards.go-to"], card: "search" }),
    press("Yes, go ahead.", { acts: ["card.press"], card: "search", button: "build" }),
    press("Now the one about the crew logs.", { acts: ["cards.go-to"], card: "logs" }),
    press("No, don't keep them longer.", {
      acts: ["card.press"],
      card: "logs",
      button: "leave-logs",
    }),
    talk("Thanks, that's all."),
  ],
} satisfies Omit<SpokenCall, "name">;
