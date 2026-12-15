import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { type DaybreakRequestFailure, daybreakRequestFailureSchema } from "@shared/daybreak";
import { DaybreakBlocked, daybreakFailureText } from "@shared/daybreakWords";
import type { ModelSession, SessionEvent } from "../session/session";

/** One operation stops, not every session using the same account runtime. */
export class DaybreakSession {
  private held: DaybreakRequestFailure | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(failure?: DaybreakRequestFailure) {
    if (failure) this.hold(failure);
  }

  get failure(): DaybreakRequestFailure | undefined {
    return this.held ? daybreakRequestFailureSchema.parse(this.held) : undefined;
  }

  hold(failure: DaybreakRequestFailure): void {
    // Later synthetic refusals must not replace the request that actually failed.
    if (this.held) return;
    this.held = daybreakRequestFailureSchema.parse(failure);
    for (const listener of [...this.listeners]) listener();
    this.listeners.clear();
  }

  onFailure(listener: () => void): () => void {
    if (this.held) listener();
    else this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  toolResult(result: unknown): void {
    if (!result || typeof result !== "object" || !("details" in result)) return;
    const details = result.details;
    if (!details || typeof details !== "object" || !("daybreakFailure" in details)) return;
    const failure = daybreakRequestFailureSchema.safeParse(details.daybreakFailure);
    if (failure.success) this.hold(failure.data);
  }

  event(event: SessionEvent): SessionEvent {
    const failure = this.failure;
    if (event.type !== "turn_failed" || !failure) return event;
    return {
      type: "turn_failed",
      taskId: event.taskId,
      error: daybreakFailureText(failure.failure),
      daybreakFailure: failure,
    };
  }

  assertOpen(): void {
    const failure = this.failure;
    if (failure) throw new DaybreakBlocked(failure);
  }
}

export function watchDaybreak(
  session: ModelSession,
  settings: SettingsManager,
  daybreak: DaybreakSession,
): ModelSession {
  const detach = daybreak.onFailure(() => {
    settings.setRetryEnabled(false);
    settings.setCompactionEnabled(false);
  });
  void session.closed().then(detach, detach);
  return session;
}
