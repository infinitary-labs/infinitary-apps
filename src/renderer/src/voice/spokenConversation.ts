import type { FmEvent } from "@shared/events";
import { SpokenReplyQueue } from "./spokenReplyQueue";

/** Matches fresh input receipts to the window that sent them. */
export class SpokenConversation {
  private readonly queue: SpokenReplyQueue;
  private eligible = false;
  private pending: string | null = null;

  constructor(start: (text: string) => void, stop: () => void) {
    this.queue = new SpokenReplyQueue(start, stop);
  }

  setEligibility(eligible: boolean): void {
    this.eligible = eligible;
    if (!eligible) this.pending = null;
    this.queue.setEligibility(eligible);
  }

  beginInput(id: string): void {
    this.queue.clearConversation();
    this.pending = this.eligible ? id : null;
  }

  disconnect(): void {
    this.pending = null;
    this.eligible = false;
    this.queue.disconnect();
  }

  event(event: FmEvent): void {
    if (event.type === "user_turn") {
      this.queue.clearConversation();
      if (event.askId && event.spokenInputId && event.spokenInputId === this.pending) {
        this.pending = null;
        this.queue.activate(event.askId);
      }
    } else if (event.type === "firstmate_speech" && event.spokenReplyId) {
      this.queue.receive({ id: event.spokenReplyId, askId: event.askId, text: event.text });
    } else if (event.type === "firstmate_reply" && event.spokenReplyId && event.askId) {
      this.queue.receive({
        id: event.spokenReplyId,
        askId: event.askId,
        text: event.spokenWords ?? event.words ?? event.text,
      });
    }
  }

  stop(): void {
    this.queue.interrupt();
  }

  replay(): void {
    this.queue.replay();
  }
}
