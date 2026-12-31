import { stat } from "node:fs/promises";
import { join } from "node:path";
import { cardFileStoredName } from "@shared/cardFiles";
import type { Card } from "@shared/cards";
import { type AppPaths, crewmateCardPicturesDir } from "../paths";
import type { CardStore } from "../storage/cardStore";
import type { TaskRecord } from "../storage/taskRecordTypes";
import { homeCardFileReads } from "./cardFileReads";
import type { FileRouter } from "./fileRouter";
import { TaskAttachmentAccess } from "./taskAttachmentAccess";
import { TaskAttachmentOffers } from "./taskAttachmentOffers";

export function homeTaskAttachments(options: {
  cardStore: CardStore;
  supervisor: { cards: { shown(id: string): Card | undefined } };
  tasks: { get(id: string): TaskRecord | undefined };
  paths: AppPaths;
  workDevices: { inReach(computer: string): boolean };
  files: FileRouter;
}) {
  const { cardStore, supervisor, tasks, paths, workDevices, files } = options;
  const cardFiles = homeCardFileReads((id) => cardStore.get(id), paths, files);
  const offers = new TaskAttachmentOffers(
    cardStore,
    (id) => supervisor.cards.shown(id),
    (id) => tasks.get(id),
    async (file, taskId) => {
      if (file.computer) return workDevices.inReach(file.computer) ? "unknown" : "unavailable";
      try {
        const kept = await stat(
          join(crewmateCardPicturesDir(paths, taskId), cardFileStoredName(file.id)),
        );
        return kept.isFile() && kept.size === file.bytes ? "available" : "unavailable";
      } catch {
        return "unavailable";
      }
    },
  );
  return { cardFiles, taskAttachments: new TaskAttachmentAccess(offers, cardFiles) };
}
