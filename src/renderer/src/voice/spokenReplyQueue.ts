export type SpokenReply = {
  id: string;
  askId: string;
  text: string;
};

/** Routes live replies by identity; reconnects never supply the saved history here. */
export class SpokenReplyQueue {
  private readonly seen = new Set<string>();
  private eligible = false;
  private activeAsk: string | null = null;
  private last: SpokenReply | null = null;
  private playing = false;

  constructor(
    private readonly start: (text: string) => void,
    private readonly stop: () => void,
  ) {}

  setEligibility(eligible: boolean): void {
    this.eligible = eligible;
    if (!eligible) {
      this.interrupt();
      this.activeAsk = null;
      this.last = null;
    }
  }

  activate(askId: string): void {
    if (this.activeAsk === askId) return;
    this.interrupt();
    this.activeAsk = this.eligible ? askId : null;
    this.last = null;
  }

  clearConversation(): void {
    this.interrupt();
    this.activeAsk = null;
    this.last = null;
  }

  disconnect(): void {
    this.clearConversation();
    this.eligible = false;
  }

  receive(reply: SpokenReply): void {
    if (this.seen.has(reply.id)) return;
    this.seen.add(reply.id);
    if (!this.eligible || reply.askId !== this.activeAsk) return;
    this.interrupt();
    this.last = reply;
    this.play(reply.text);
  }

  interrupt(): void {
    if (!this.playing) return;
    this.playing = false;
    this.stop();
  }

  replay(): void {
    if (!this.eligible || !this.last || this.last.askId !== this.activeAsk) return;
    this.interrupt();
    this.play(this.last.text);
  }

  private play(text: string): void {
    this.playing = true;
    this.start(text);
  }
}
