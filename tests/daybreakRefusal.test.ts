import { describe, expect, it } from "vitest";
import { clientFrameSchema } from "../src/shared/connection";
import type { DaybreakHold, DaybreakRequestFailure } from "../src/shared/daybreak";
import { DaybreakBlocked, readDaybreakBlocked } from "../src/shared/daybreakWords";
import { ErrorWithDetails, errorFromResult, errorResult } from "../src/shared/remoteError";

const failure: DaybreakRequestFailure = {
  requestId: "7b67db20-c47b-48f1-b50e-3e895aec7ccf",
  accountId: "acct-codex",
  model: { provider: "openai-codex", id: "gpt-6.1-sol" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed",
  failure: "unconfirmed",
};
function held(): DaybreakHold {
  return {
    failure: { ...failure, model: { ...failure.model } },
    sessionId: "fake-session",
    heldAt: 1797020350697,
  };
}
function received(hold: unknown, stopped: unknown = failure) {
  const error = new ErrorWithDetails("Worker refused this request.", {
    kind: "daybreak",
    failure: stopped,
    ...(hold === undefined ? {} : { hold }),
  });
  const frame = clientFrameSchema.parse(
    JSON.parse(
      JSON.stringify({
        t: "result",
        id: "open:again",
        ...errorResult(error),
      }),
    ),
  );
  if (frame.t !== "result" || frame.ok) throw new Error("Expected the worker's refusal frame");
  return readDaybreakBlocked(errorFromResult(frame));
}
function expectStopped(value: ReturnType<typeof readDaybreakBlocked>) {
  expect(value).toBeInstanceOf(DaybreakBlocked);
  expect(value).toMatchObject({ failure });
  if (!value) throw new Error("Missing typed stop");
  return value;
}

// The Daybreak stop contract must survive factory refusal before a home proxy exists (docs/helper.md).
describe("Daybreak factory-refusal facts", () => {
  it("preserves the worker's conversation marker through a refusal result frame", () => {
    const hold = held();
    expect(expectStopped(received(hold))).toMatchObject({ hold });
  });

  it.each([
    { name: "missing", hold: undefined },
    { name: "null", hold: null },
    { name: "missing conversation", hold: { failure, heldAt: 1797020350697 } },
    { name: "invalid conversation", hold: { ...held(), sessionId: 42 } },
    { name: "invalid timestamp", hold: { ...held(), heldAt: "unknown" } },
  ])("keeps a valid stop with $name optional metadata, without inventing a marker", ({ hold }) => {
    const stopped = expectStopped(received(hold));
    expect(Reflect.get(stopped, "hold")).toBeUndefined();
  });

  it.each([
    { name: "request", change: { requestId: "ef7a61e8-25a3-4d57-a447-ad7d40f8d7e4" } },
    { name: "account", change: { accountId: "acct-personal" } },
    { name: "model", change: { model: { provider: "openai-codex", id: "another-model" } } },
    { name: "reported result", change: { reported: "daybreak_blue" } },
  ])("does not borrow recovery metadata with a different $name", ({ change }) => {
    const stopped = expectStopped(received({ ...held(), failure: { ...failure, ...change } }));
    expect(Reflect.get(stopped, "hold")).toBeUndefined();
  });

  it("keeps decoded identity independent of later changes to the received metadata", () => {
    const hold = held();
    const stopped = expectStopped(
      readDaybreakBlocked(
        new ErrorWithDetails("Worker refused.", {
          kind: "daybreak",
          failure,
          hold,
        }),
      ),
    );
    hold.sessionId = "another-conversation";
    hold.failure.accountId = "acct-personal";
    expect(stopped).toMatchObject({ hold: held() });
  });

  it("does not use recovery metadata to invent a valid stop from invalid failure facts", () => {
    expect(received(held(), { ...failure, requested: false })).toBeUndefined();
  });
});
