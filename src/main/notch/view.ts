import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { PhonePushGlance } from "@shared/phonePush";
import { outsideWords } from "../host/outsideWords";
import type { GlanceView } from "./page";
import type { Pop } from "./state";

/** The words a card's ask wears in the list: the notification's own. */
function askWord(ask: PhonePushGlance["cards"][number]["ask"]): string {
  if (ask === "merge") return m.noticeReadyToMerge();
  return ask === "note" ? m.uiCardKindNote() : m.uiCardKindDecision();
}

/**
 * What one display draws: the two counts, the list rows and the pop on show,
 * in the language the app speaks now (docs/glance.md, "What shows at rest").
 * Every title and line from the board passes `outsideWords`, as a system
 * notification's words do (docs/private-details.md, "Words the system draws").
 */
export function glanceView(
  glance: PhonePushGlance,
  pop: { pop: Pop; more: number } | undefined,
  held: boolean,
  rightToLeft: boolean,
): GlanceView {
  return {
    working: formatNumber(glance.working),
    // The cards waiting on you: the open stack the list below draws from, not the tasks' waiting count.
    waiting: formatNumber(glance.open),
    workingLabel: m.glanceLabelWorking(),
    waitingLabel: m.glanceLabelWaiting(),
    waitingHeading: m.glanceHeadingWaiting(),
    workingHeading: m.glanceHeadingWorking(),
    rtl: rightToLeft,
    cards: glance.cards.map((card) => ({
      id: card.id,
      title: outsideWords(card.title),
      ask: askWord(card.ask),
      project: outsideWords(card.project ?? ""),
    })),
    tasks: glance.tasks.map((task) => ({
      id: task.id,
      key: outsideWords(task.key),
      title: outsideWords(task.title),
    })),
    pop: pop
      ? {
          n: String(pop.pop.seq),
          id: pop.pop.cardId,
          from: outsideWords(pop.pop.subtitle ?? ""),
          title: outsideWords(pop.pop.title),
          body: outsideWords(pop.pop.body),
          more: pop.more > 0 ? m.glanceMore({ count: formatNumber(pop.more) }) : "",
        }
      : null,
    held,
  };
}
