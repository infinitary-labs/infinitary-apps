import { randomUUID } from "node:crypto";
import { DAYBREAK_BLUE, type DaybreakFailureCode, type DaybreakSelection } from "@shared/daybreak";
import { daybreakFailureText } from "@shared/daybreakWords";

export type DaybreakSnapshot = Readonly<{
  accountId: string;
  enabled: boolean;
  generation: number;
}>;

export class DaybreakFailure extends Error {
  constructor(readonly code: DaybreakFailureCode) {
    super(daybreakFailureText(code));
    this.name = "DaybreakFailure";
  }
}

/** One adapter attempt owns its payload and completion, including a speed-only retry. */
export class DaybreakRequest {
  private selection: DaybreakSelection;
  private completed = false;
  private responseId: string | undefined;
  private readonly snapshot: DaybreakSnapshot;

  constructor(
    snapshot: DaybreakSnapshot,
    model: { provider: string; id: string },
    private readonly record: (selection: DaybreakSelection) => void = () => {},
  ) {
    this.snapshot = { ...snapshot };
    this.selection = {
      requestId: randomUUID(),
      accountId: snapshot.accountId,
      model: { provider: model.provider, id: model.id },
      requested: snapshot.enabled,
      sent: false,
      phase: "requested",
    };
    this.publish();
  }

  read(): DaybreakSelection {
    return { ...this.selection, model: { ...this.selection.model } };
  }

  payload(payload: unknown, supported: boolean, generation: number): unknown {
    if (!this.snapshot.enabled) return payload;
    if (this.selection.failure) throw new DaybreakFailure(this.selection.failure);
    if (this.completed) this.reject("interrupted");
    if (generation !== this.snapshot.generation) this.reject("changed-login");
    if (!supported) this.reject("unsupported-route");
    const body = asRecord(payload);
    if (!body) this.reject("payload");
    const programs = body.access_programs === undefined ? {} : asRecord(body.access_programs);
    if (!programs) this.reject("payload");
    this.selection = { ...this.selection, sent: true, phase: "sent" };
    this.publish();
    return { ...body, access_programs: { ...programs, cyber: DAYBREAK_BLUE } };
  }

  event(value: unknown): void {
    if (!this.snapshot.enabled || this.completed || this.selection.failure) return;
    const event = asRecord(value);
    const response = asRecord(event?.response);
    if (event?.type === "response.created" && typeof response?.id === "string") {
      this.responseId ??= response.id;
      return;
    }
    if (event?.type !== "response.completed" && event?.type !== "response.done") return;
    this.completed = true;
    const program = asRecord(response?.access_programs)?.cyber;
    // A provider controls this value; keep a bounded program identifier, never arbitrary reply text.
    const reported =
      typeof program === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(program) ? program : undefined;
    const matching = this.responseId === undefined || response?.id === this.responseId;
    const confirmed = this.selection.sent && matching && reported === DAYBREAK_BLUE;
    this.selection = {
      ...this.selection,
      ...(reported ? { reported } : {}),
      phase: confirmed ? "confirmed" : "unconfirmed",
      ...(!confirmed ? { failure: "unconfirmed" as const } : {}),
    };
    this.publish();
  }

  finish(): void {
    if (!this.snapshot.enabled) return;
    if (this.selection.failure) throw new DaybreakFailure(this.selection.failure);
    if (this.selection.phase !== "confirmed") this.reject("unconfirmed");
  }

  fail(code: DaybreakFailureCode): void {
    if (!this.snapshot.enabled || this.selection.failure) return;
    this.selection = { ...this.selection, phase: "failed", failure: code };
    this.publish();
  }

  private reject(code: DaybreakFailureCode): never {
    this.fail(code);
    throw new DaybreakFailure(code);
  }

  private publish(): void {
    this.record(this.read());
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
