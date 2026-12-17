import { CardService } from "../../../src/core/orchestrator/cardService";
import { resolveFirstmateCardId } from "../../../src/core/pi/cardTool";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

const STABLE_ID = "path-reveal";

type Input = { title: string; body: string; captain: string; answer: string };

export const asked: HomeRead[] = [["inf:cards:thread", [resolveFirstmateCardId(STABLE_ID)]]];

/**
 * The first mate's note naming a folder in its body, the captain's question
 * under it and the first mate's answer naming a file, written through the
 * real card and thread seams (`CardService`).
 */
export default function seed(userDataDir: string, input: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const service = new CardService({
      now: () => Date.now(),
      tasks: new TaskService({ db, strict: true }),
      cardStore: new CardStore(db),
      syncCaptainGate: () => {},
      closeAnsweredTask: () => false,
      settleFacts: () => undefined,
      followupNotice: () => undefined,
      broadcastCrewCounts: () => {},
      broadcastEvent: () => {},
      broadcastCards: () => {},
    });
    try {
      const id = service.addFirstmateCard({
        id: STABLE_ID,
        title: input.title,
        body: input.body,
        actions: [],
      });
      service.addMessage(id, "captain", input.captain);
      service.addMessage(id, "firstmate", input.answer);
      service.closeOut({ kind: "firstmate" }, "turn-end");
    } finally {
      service.dispose();
    }
  } finally {
    db.close();
  }
}
