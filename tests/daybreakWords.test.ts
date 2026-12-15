import { describe, expect, it } from "vitest";
import {
  type DaybreakDiscovery,
  type DaybreakSelection,
  readDaybreakPrograms,
} from "../src/shared/daybreak";
import { daybreakDiscoveryWords, daybreakRequestWords } from "../src/shared/daybreakWords";
import { formatDateTime } from "../src/shared/i18n/format";

const request: DaybreakSelection = {
  requestId: "a39023c7-8d3b-4b45-9880-72307eb7c5b1",
  accountId: "acct_work",
  model: { provider: "openai-codex", id: "gpt-6.2-sol" },
  requested: true,
  sent: true,
  phase: "sent",
};
const readAt = 1796256000000;
const failedAt = readAt + 60_000;
const when = (at: number) => formatDateTime(at, { dateStyle: "medium", timeStyle: "short" });

// The accepted account specification distinguishes selection, transmission, confirmation and discovery provenance.
describe("Daybreak status words", () => {
  it("does not describe a selected and sent program as provider confirmation", () => {
    expect(daybreakRequestWords(request)).toEqual({
      requested: "Daybreak Blue",
      sent: "Daybreak Blue",
      reported: "Not reported",
      outcome: "Waiting for this request’s completion report.",
    });
    expect(
      daybreakRequestWords({ ...request, phase: "confirmed", reported: "daybreak_blue" }).outcome,
    ).toBe("Blue confirmed for this request.");
  });

  it("keeps a mismatched provider report and its stopped outcome distinct", () => {
    expect(
      daybreakRequestWords({
        ...request,
        phase: "unconfirmed",
        reported: "standard",
        failure: "unconfirmed",
      }),
    ).toEqual({
      requested: "Daybreak Blue",
      sent: "Daybreak Blue",
      reported: "standard",
      outcome:
        "This response did not confirm Daybreak Blue. Review this account’s Daybreak Blue setting before continuing.",
    });
  });

  it("does not say an invalid payload was sent", () => {
    expect(
      daybreakRequestWords({ ...request, sent: false, phase: "failed", failure: "payload" }),
    ).toMatchObject({ requested: "Daybreak Blue", sent: "Not sent", reported: "Not reported" });
  });

  it.each([
    { programs: undefined, state: "The model list did not report access programs." },
    { programs: [], state: "The model list reported no access programs." },
    {
      programs: ["future_program"],
      state: "The model list returned an unrecognized access-program reading.",
    },
    { programs: ["daybreak_blue"], state: "Advertised programs" },
  ])("keeps $state separate from confirmed access", ({ programs, state }) => {
    const reading: DaybreakDiscovery = {
      accountId: "acct_work",
      modelId: "gpt-6.2-sol",
      readAt,
      stale: false,
      ...readDaybreakPrograms(programs),
    };
    expect(daybreakDiscoveryWords(reading)).toEqual({
      state,
      programs: programs ?? [],
      provenance: [`Read ${when(readAt)}`],
    });
  });

  it("keeps the original read date beside a later failed refresh", () => {
    expect(
      daybreakDiscoveryWords({
        accountId: "acct_work",
        modelId: "gpt-6.2-sol",
        state: "offered",
        programs: ["daybreak_blue"],
        readAt,
        stale: true,
        failedAt,
      }),
    ).toEqual({
      state: "Advertised programs",
      programs: ["daybreak_blue"],
      provenance: [`Read ${when(readAt)}`, "Out of date", `Refresh failed ${when(failedAt)}`],
    });
  });

  it("does not give a failed initial reading a successful read date", () => {
    expect(
      daybreakDiscoveryWords({
        accountId: "acct_work",
        modelId: "gpt-6.2-sol",
        state: "failed",
        readAt,
        stale: true,
      }),
    ).toEqual({
      state: "The model list could not be read.",
      programs: [],
      provenance: ["Out of date", `Refresh failed ${when(readAt)}`],
    });
  });
});
