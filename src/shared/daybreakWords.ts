import { z } from "zod";
import {
  type DaybreakDiscovery,
  type DaybreakFailureCode,
  type DaybreakHold,
  type DaybreakRequestFailure,
  type DaybreakSelection,
  daybreakHoldSchema,
  daybreakRequestFailureSchema,
} from "./daybreak";
import { formatDateTime } from "./i18n/format";
import * as m from "./i18n/messages.generated";
import { ErrorWithDetails } from "./remoteError";

export class DaybreakBlocked extends ErrorWithDetails {
  private readonly held?: DaybreakHold;

  constructor(
    readonly failure: DaybreakRequestFailure,
    hold?: DaybreakHold,
  ) {
    const matched = matchingHold(failure, hold);
    super(daybreakFailureText(failure.failure), {
      kind: "daybreak",
      failure: { ...failure, model: { ...failure.model } },
      ...(matched ? { hold: daybreakHoldSchema.parse(matched) } : {}),
    });
    this.held = matched;
    this.name = "DaybreakBlocked";
  }

  get hold(): DaybreakHold | undefined {
    return matchingHold(this.failure, this.held);
  }
}

function matchingHold(failure: DaybreakRequestFailure, value: unknown): DaybreakHold | undefined {
  if (value === undefined) return undefined;
  const hold = daybreakHoldSchema.safeParse(value);
  const stopped = daybreakRequestFailureSchema.safeParse(failure);
  if (!hold.success || !stopped.success) return undefined;
  // Compare normalized facts; optional metadata must never replace or invalidate the stop.
  return JSON.stringify(hold.data.failure) === JSON.stringify(stopped.data) ? hold.data : undefined;
}

const blockedDetailsSchema = z.object({
  kind: z.literal("daybreak"),
  failure: daybreakRequestFailureSchema,
  hold: z.unknown().optional(),
});

export function readDaybreakBlocked(error: unknown): DaybreakBlocked | undefined {
  const seen = new Set<Error>();
  for (
    let current = error;
    current instanceof Error && !seen.has(current);
    current = current.cause
  ) {
    seen.add(current);
    if (current instanceof DaybreakBlocked) return current;
    if (current instanceof ErrorWithDetails) {
      const read = blockedDetailsSchema.safeParse(current.details);
      if (read.success)
        return new DaybreakBlocked(
          read.data.failure,
          matchingHold(read.data.failure, read.data.hold),
        );
    }
  }
  return undefined;
}

export function daybreakFailureText(code: DaybreakFailureCode): string {
  const reason = {
    "unsupported-route": m.daybreakFailureUnsupported,
    payload: m.daybreakFailurePayload,
    "changed-login": m.daybreakFailureLogin,
    unconfirmed: m.daybreakFailureUnconfirmed,
    refused: m.daybreakFailureRefused,
    interrupted: m.daybreakFailureInterrupted,
  }[code]();
  return m.daybreakFailure({ reason });
}

export function daybreakRequestWords(selection: DaybreakSelection): {
  requested: string;
  sent: string;
  reported: string;
  outcome: string;
} {
  return {
    requested: selection.requested ? m.daybreakLabel() : m.daybreakNoOverride(),
    sent: selection.sent ? m.daybreakLabel() : m.daybreakNotSent(),
    reported: selection.reported ?? m.daybreakUnreported(),
    outcome: selection.failure
      ? daybreakFailureText(selection.failure)
      : selection.phase === "confirmed"
        ? m.daybreakConfirmed()
        : selection.phase === "unconfirmed"
          ? m.daybreakFailureUnconfirmed()
          : selection.phase === "failed"
            ? m.daybreakFailureInterrupted()
            : m.daybreakAwaiting(),
  };
}

export function daybreakDiscoveryWords(reading: DaybreakDiscovery): {
  state: string;
  programs: readonly string[];
  provenance: string[];
} {
  const state = {
    absent: m.daybreakDiscoveryMissing,
    empty: m.daybreakDiscoveryEmpty,
    unknown: m.daybreakDiscoveryUnknown,
    failed: m.daybreakDiscoveryFailed,
    offered: m.daybreakDiscovery,
  }[reading.state]();
  const when = (at: number) => formatDateTime(at, { dateStyle: "medium", timeStyle: "short" });
  return {
    state,
    programs: reading.programs ?? [],
    provenance: [
      ...(reading.state === "failed" ? [] : [m.daybreakReadAt({ when: when(reading.readAt) })]),
      ...(reading.stale ? [m.daybreakStale()] : []),
      ...(reading.failedAt !== undefined || reading.state === "failed"
        ? [m.daybreakFailedAt({ when: when(reading.failedAt ?? reading.readAt) })]
        : []),
    ],
  };
}
