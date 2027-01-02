/** The waits between tries, in milliseconds; the last repeats. */
export const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const;

/** The one pending try for addresses the connection could not listen on (docs/connection.md). */
export class BindRetry {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private said: ReadonlySet<string> = new Set();

  constructor(
    private readonly options: {
      waits: readonly number[];
      tryAgain: () => void;
      onProblem: (text: string) => void;
    },
  ) {}

  /** Says each problem the last try did not, and leaves a try already pending where it is. */
  failed(problems: ReadonlySet<string>): void {
    for (const problem of problems) if (!this.said.has(problem)) this.options.onProblem(problem);
    this.said = problems;
    if (this.timer) return;
    const { waits } = this.options;
    const wait = waits[Math.min(this.failures, waits.length - 1)] ?? 30_000;
    this.failures += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.options.tryAgain();
    }, wait);
    this.timer.unref?.();
  }

  /** Tries at once if a try is pending, and starts the waits over. */
  now(): void {
    if (!this.timer) return;
    this.stopWaiting();
    this.options.tryAgain();
  }

  /** Nothing is left to try. */
  clear(): void {
    this.stopWaiting();
    this.said = new Set();
  }

  private stopWaiting(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.failures = 0;
  }
}
