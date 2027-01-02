import type { StandbyView } from "@shared/standby";

/** How long a telling waits for more to tell with it, where no copy's state changed. */
const TELL_TOGETHER_MS = 250;

/**
 * Tells how each copy stands: a new state at once, how much waits or crossed
 * only so often. Each telling reads the secrets sealed for every copy from
 * the disk and is a message to every window, and a burst of files is noted in
 * thousands of turns.
 */
export class Telling {
  /** Each copy's state as last told; null before the first telling. */
  private told: string | null = null;
  private later: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly views: () => StandbyView[],
    private readonly send: (views: StandbyView[]) => void,
  ) {}

  tell(): void {
    const views = this.views();
    if (statesOf(views) !== this.told) this.sendNow(views);
    else this.later ??= setTimeout(() => this.sendNow(this.views()), TELL_TOGETHER_MS).unref();
  }

  stop(): void {
    clearTimeout(this.later);
    this.later = undefined;
  }

  private sendNow(views: StandbyView[]): void {
    this.stop();
    this.told = statesOf(views);
    this.send(views);
  }
}

const statesOf = (views: StandbyView[]) =>
  JSON.stringify(views.map(({ deviceId, state }) => [deviceId, state]));
