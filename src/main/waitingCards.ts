import { type WaitingCounts, waitingCountsOf } from "@core/waitingCounts";
import { cardsSnapshotSchema } from "@shared/cards";
import { readKeepingUnknown } from "@shared/openLists";

/** Read the window's own stack, including when it follows another computer's first mate. */
export class WaitingCards {
  private revision = 0;

  constructor(private readonly show: (counts: WaitingCounts) => void) {}

  observe(payload: unknown): void {
    const cards = readKeepingUnknown(cardsSnapshotSchema, payload);
    if (!cards.success) return;
    this.revision++;
    this.show(waitingCountsOf(cards.data));
  }

  async seed(list: () => Promise<unknown>): Promise<void> {
    // A switch clears the previous stack. A push or a second switch can overtake this read.
    this.observe([]);
    const reading = this.revision;
    const cards = await list().catch(() => undefined);
    if (this.revision === reading) this.observe(cards);
  }
}
