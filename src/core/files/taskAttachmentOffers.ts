import { type CardFile, cardFileTask } from "@shared/cardFiles";
import { type Card, onStage } from "@shared/cards";
import { TASK_ATTACHMENTS_MAX, type TaskAttachment } from "@shared/taskAttachments";
import type { CardStore } from "../storage/cardStore";
import type { TaskRecord } from "../storage/taskRecordTypes";
import { type OfferedTaskAttachment, safeTaskAttachmentLabel } from "./taskAttachments";

type OfferKey = {
  cardId: string;
  lifecycleId: string;
  offerId: string;
  taskId: string;
};

export class TaskAttachmentOffers {
  constructor(
    private readonly cards: Pick<
      CardStore,
      "availableAttachmentOffers" | "latestAvailableOffer" | "offer" | "get" | "past"
    >,
    private readonly shown: (cardId: string) => Card | undefined,
    private readonly task: (taskId: string) => TaskRecord | undefined,
    private readonly availability: (
      file: CardFile,
      taskId: string,
    ) => Promise<TaskAttachment["availability"]>,
  ) {}

  private offered(key: OfferKey): { task: TaskRecord; files: CardFile[]; at: number } | undefined {
    const card = this.cards.get(key.cardId);
    const task = this.task(key.taskId);
    if (!card || !task || card.taskId !== task.id || card.lifecycleId !== key.lifecycleId) return;
    const latest = this.cards.latestAvailableOffer(key.cardId, key.lifecycleId);
    if (!latest || latest.offerId !== key.offerId) return;
    const shown = this.shown(key.cardId);
    if (shown) {
      if (
        !onStage(shown) ||
        shown.ended ||
        shown.status !== "ready" ||
        shown.offerId !== key.offerId
      )
        return;
    } else {
      const past = this.cards.past(key.cardId);
      if (
        !past ||
        ["author-withdrawal", "host-withdrawal", "task-retired", "duplicate"].includes(
          past.ending.how,
        )
      )
        return;
    }
    const offer = this.cards.offer(key.cardId, key.offerId);
    if (!offer) return;
    return {
      task,
      files: (offer.payload.files ?? []).filter((file) => cardFileTask(file.id) === task.id),
      at: latest.at,
    };
  }

  async list(): Promise<OfferedTaskAttachment[]> {
    const result: OfferedTaskAttachment[] = [];
    const seen = new Set<string>();
    candidates: for (const candidate of this.cards.availableAttachmentOffers()) {
      const key = JSON.stringify([candidate.cardId, candidate.lifecycleId, candidate.offerId]);
      if (seen.has(key)) continue;
      seen.add(key);
      const offered = this.offered(candidate);
      if (!offered) continue;
      for (const file of offered.files) {
        if (!safeTaskAttachmentLabel(file.name)) continue;
        const availability = await this.availability(file, offered.task.id);
        if (!this.offered(candidate)) break;
        result.push({
          cardId: candidate.cardId,
          lifecycleId: candidate.lifecycleId,
          offerId: candidate.offerId,
          file,
          task: { id: offered.task.id, key: offered.task.key, title: offered.task.title },
          at: offered.at,
          availability,
        });
        if (result.length === TASK_ATTACHMENTS_MAX) break candidates;
      }
    }
    return result.filter((item) => {
      const current = this.offered({ ...item, taskId: item.task.id });
      return current?.files.some((file) => file.id === item.file.id) === true;
    });
  }

  async lookup(reference: {
    cardId: string;
    lifecycleId: string;
    offerId: string;
    task: { id: string };
    file: CardFile;
  }): Promise<OfferedTaskAttachment | undefined> {
    const offered = this.offered({ ...reference, taskId: reference.task.id });
    const file = offered?.files.find((item) => item.id === reference.file.id);
    if (!offered || !file) return;
    const availability = await this.availability(file, offered.task.id);
    const current = this.offered({ ...reference, taskId: reference.task.id });
    const currentFile = current?.files.find((item) => item.id === reference.file.id);
    if (!current || !currentFile) return;
    return {
      cardId: reference.cardId,
      lifecycleId: reference.lifecycleId,
      offerId: reference.offerId,
      file: currentFile,
      task: { id: current.task.id, key: current.task.key, title: current.task.title },
      at: current.at,
      availability,
    };
  }
}
