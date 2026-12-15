/**
 * Daybreak's stop contract (docs/helper.md) preserves typed failures across
 * remote control and never classifies identical prose as confirmation or a stop.
 * These cases exercise real pairing, connection frames and the home link;
 * the request tests own actual provider transport.
 */
import { HomeRefusalError } from "@core/devices/homeLink";
import type { DaybreakRequestFailure } from "@shared/daybreak";
import { DaybreakBlocked, readDaybreakBlocked } from "@shared/daybreakWords";
import { ErrorWithDetails, errorResult } from "@shared/remoteError";
import { afterEach, describe, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "./helpers/homeLinkHarness";

afterEach(stopHomeLinks);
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

async function crossed(error: Error, from: "home" | "worker") {
  const at = await home({
    wrapDispatch: (dispatch) => async (channel, args, actor) => {
      if (channel === "inf:work:progress") throw error;
      return dispatch(channel, args, actor);
    },
  });
  const grant = await at.joinWork();
  const { link, states, until } = follow(grant, {
    onInvoke: async () => {
      throw error;
    },
  });
  link.start();
  await until(() => states.at(-1)?.contact === "in-reach");
  const request =
    from === "home"
      ? link.ask("inf:work:progress", [
          { task: "task-daybreak", callId: "call:held", text: "Keep the partial findings." },
        ])
      : at
          .connection()
          .ask(grant.deviceId, "inf:session:prompt", [
            { task: "task-daybreak", orderId: "rows:26", text: "Continue the work." },
          ]);
  return request.then(
    () => undefined,
    (caught: unknown) => caught,
  );
}

describe.each(["home", "worker"] as const)("a refusal sent by the %s", (from) => {
  it("retains the failed request's typed facts across the connection", async () => {
    const received = await crossed(new DaybreakBlocked(failure), from);
    expect(received).toBeInstanceOf(ErrorWithDetails);
    expect(readDaybreakBlocked(received)?.failure).toEqual(failure);
    if (from === "home") expect(received).toBeInstanceOf(HomeRefusalError);
  });

  it("does not turn the same prose into a Daybreak stop", async () => {
    const text = new DaybreakBlocked(failure).message;
    const received = await crossed(new Error(text), from);
    expect(received).toMatchObject({ message: text });
    expect(readDaybreakBlocked(received)).toBeUndefined();
    if (from === "home") expect(received).toBeInstanceOf(HomeRefusalError);
  });

  it("preserves a refusal without trusting malformed request facts", async () => {
    const received = await crossed(
      new ErrorWithDetails(new DaybreakBlocked(failure).message, {
        kind: "daybreak",
        failure: { ...failure, sent: "yes" },
      }),
      from,
    );
    expect(received).toBeInstanceOf(ErrorWithDetails);
    expect(readDaybreakBlocked(received)).toBeUndefined();
  });
});

it("finds typed facts beneath an error wrapper without reading its prose", () => {
  const received = new Error("The call could not finish.", {
    cause: new ErrorWithDetails("The remote call failed.", { kind: "daybreak", failure }),
  });
  expect(readDaybreakBlocked(received)?.failure).toEqual(failure);
});

it("does not serialize arbitrary properties of an ordinary error", () => {
  const error = Object.assign(new Error("The call failed."), {
    details: { kind: "daybreak", failure },
    localState: { accountId: "acct-personal" },
  });
  expect(errorResult(error)).toEqual({ ok: false, error: "The call failed." });
});
