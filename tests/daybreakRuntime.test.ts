import { afterEach, describe, expect, it } from "vitest";
import { codexSearchSpec, SearchCapture } from "../src/core/pi/codexSearch";
import { speedRuntime } from "../src/core/pi/crewSpeed";
import { daybreakRuntime, daybreakSelectionOf } from "../src/core/pi/daybreakRuntime";
import { DaybreakSession } from "../src/core/pi/daybreakSession";
import { catalogRefreshesSettled } from "../src/core/pi/modelRuntime";
import { seatEventsFromPiEvent } from "../src/core/pi/piEvents";
import { observeRequests } from "../src/core/pi/requestObserver";
import type { DaybreakSelection } from "../src/shared/daybreak";
import { supportsDaybreak } from "../src/shared/daybreak";
import { DaybreakBlocked } from "../src/shared/daybreakWords";
import { daybreakProvider } from "./helpers/daybreakProvider";
import { deferred } from "./helpers/deferred";

const providers: Awaited<ReturnType<typeof daybreakProvider>>[] = [];
afterEach(async () => {
  await catalogRefreshesSettled();
  for (const provider of providers.splice(0)) await provider.close();
});
const context = {
  messages: [{ role: "user" as const, content: "Reply with OK.", timestamp: 1796256000000 }],
};
async function fixture() {
  const provider = await daybreakProvider();
  providers.push(provider);
  const raw = await provider.runtime("account-work");
  const model = raw.getModel("openai-codex", "gpt-6.2-sol");
  if (!model) throw new Error("The pinned Pi catalog must contain the requested model.");
  let enabled = true;
  const records: DaybreakSelection[] = [];
  const runtime = daybreakRuntime(raw, {
    read: () => ({ accountId: "acct_work", enabled, generation: 0 }),
    supports: (selected) => supportsDaybreak(selected),
    record: (selection) => records.push(selection),
  });
  return {
    provider,
    runtime,
    model,
    records,
    enable: (on: boolean) => {
      enabled = on;
    },
  };
}

// The accepted account specification requires real Pi serialization, not only successful payload callbacks.
describe("Daybreak through the production Codex adapter", () => {
  it("sends the opted-in program over SSE and keeps another account off", async () => {
    const { provider, runtime, model, records } = await fixture();
    const reply = await runtime.completeSimple(model, context, {
      transport: "sse",
      onPayload: (body) => ({ ...(body as object), service_tier: "default" }),
    });
    expect(reply.stopReason).toBe("stop");
    expect(reply.content).toContainEqual(expect.objectContaining({ type: "text", text: "OK" }));
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({
      transport: "sse",
      account: "account-work",
      body: { access_programs: { cyber: "daybreak_blue" }, service_tier: "default" },
    });
    expect(records.map((record) => record.phase)).toEqual(["requested", "sent", "confirmed"]);
    expect(daybreakSelectionOf(reply)?.reported).toBe("daybreak_blue");

    const rawOther = await provider.runtime("account-personal");
    const other = daybreakRuntime(rawOther, {
      read: () => ({ accountId: "acct_personal", enabled: false, generation: 0 }),
      supports: supportsDaybreak,
      record: () => {},
    });
    const otherModel = rawOther.getModel("openai-codex", "gpt-6.2-sol");
    if (!otherModel) throw new Error("The pinned Pi catalog must contain the requested model.");
    await other.completeSimple(otherModel, context, { transport: "sse" });
    expect(provider.requests[1]?.account).toBe("account-personal");
    expect(provider.requests[1]?.body.access_programs).toBeUndefined();
  });

  it.each([undefined, "standard", "daybreak_red"])(
    "retains output but stops when the provider reports %s",
    async (program) => {
      const { provider, runtime, model } = await fixture();
      provider.report(program);
      const reply = await runtime.completeSimple(model, context, { transport: "sse" });
      expect(reply.stopReason).toBe("error");
      expect(reply.content).toContainEqual(expect.objectContaining({ type: "text", text: "OK" }));
      expect(daybreakSelectionOf(reply)?.failure).toBe("unconfirmed");
      expect(provider.requests).toHaveLength(1);
      expect(provider.requests[0]?.body.access_programs).toEqual({ cyber: "daybreak_blue" });
    },
  );

  it.each([
    { report: "daybreak_blue", phase: "confirmed", failure: undefined },
    { report: "standard", phase: "unconfirmed", failure: "unconfirmed" },
  ])(
    "keeps the $phase request facts through observer copying and JSON persistence",
    async ({ report, phase, failure }) => {
      const { provider, runtime, model } = await fixture();
      provider.report(report);
      const observed = observeRequests(runtime);
      const reply = await observed.runtime.completeSimple(model, context, { transport: "sse" });
      const expected = {
        accountId: "acct_work",
        model: { provider: "openai-codex", id: "gpt-6.2-sol" },
        requested: true,
        sent: true,
        reported: report,
        phase,
      };
      expect(daybreakSelectionOf(reply)).toMatchObject(expected);
      const saved = daybreakSelectionOf(JSON.parse(JSON.stringify(observed.requests[0]?.message)));
      expect(saved).toMatchObject(expected);
      expect(saved?.failure).toBe(failure);
      expect(saved?.requestId).toBe(daybreakSelectionOf(reply)?.requestId);
      const events = seatEventsFromPiEvent(
        { type: "turn_end", message: reply },
        "task-work",
        model.provider,
      );
      expect(events.filter((event) => event.type === "turn_failed")).toEqual(
        failure
          ? [
              expect.objectContaining({
                type: "turn_failed",
                taskId: "task-work",
                daybreakFailure: expect.objectContaining({ ...expected, failure }),
              }),
            ]
          : [],
      );
      expect(events).toContainEqual({ type: "turn_closed", text: "OK" });
    },
  );

  // The accepted failure rule stops the operation, including summaries and cache warms,
  // without turning its account into an outage for unrelated sessions.
  it.each(["streamSimple", "completeSimple"] as const)(
    "blocks %s after the operation's first failure, even when the setting is now off",
    async (method) => {
      const { provider, runtime, model, enable } = await fixture();
      provider.report("standard");
      const observed = observeRequests(runtime);
      const reply = await observed.runtime.completeSimple(model, context, { transport: "sse" });
      const failure = observed.daybreak.failure;
      expect(failure).toMatchObject({ phase: "unconfirmed", reported: "standard" });
      expect(reply.content).toContainEqual(expect.objectContaining({ type: "text", text: "OK" }));
      enable(false);
      provider.report("daybreak_blue");
      expect(() =>
        observed.runtime[method](model, context, { transport: "sse", cacheRetention: "none" }),
      ).toThrow(DaybreakBlocked);
      expect(provider.requests).toHaveLength(1);
      expect(observed.requests).toHaveLength(1);
      expect(observed.daybreak.failure).toEqual(failure);
    },
  );

  it("keeps independent operations usable on the same account runtime", async () => {
    const { provider, runtime, model } = await fixture();
    const failed = observeRequests(runtime);
    const other = observeRequests(runtime);
    provider.report("standard");
    await failed.runtime.completeSimple(model, context, { transport: "sse" });
    provider.report("daybreak_blue");
    const reply = await other.runtime.completeSimple(model, context, { transport: "sse" });
    expect(reply.stopReason).toBe("stop");
    expect(daybreakSelectionOf(reply)?.phase).toBe("confirmed");
    expect(other.daybreak.failure).toBeUndefined();
    expect(() => failed.runtime.streamSimple(model, context, { transport: "sse" })).toThrow(
      DaybreakBlocked,
    );
    expect(provider.requests.map((request) => request.account)).toEqual([
      "account-work",
      "account-work",
    ]);
  });

  it("restores an operation stop from copied failure facts, not mutable message identity", async () => {
    const { provider, runtime, model } = await fixture();
    provider.report("standard");
    const observed = observeRequests(runtime);
    await observed.runtime.completeSimple(model, context, { transport: "sse" });
    const saved = JSON.parse(JSON.stringify(observed.daybreak.failure));
    const restored = new DaybreakSession(saved);
    saved.failure = "refused";
    const exposed = restored.failure;
    if (!exposed) throw new Error("The operation must retain its failed request.");
    exposed.model.id = "changed-by-reader";
    expect(restored.failure).toEqual(observed.daybreak.failure);
    const reopened = observeRequests(runtime, undefined, restored);
    expect(() => reopened.runtime.completeSimple(model, context, { transport: "sse" })).toThrow(
      DaybreakBlocked,
    );
    expect(provider.requests).toHaveLength(1);
  });

  it("stops a delayed payload after another request fails without replacing the first failure", async () => {
    const { provider, runtime, model } = await fixture();
    provider.report("standard");
    const observed = observeRequests(runtime);
    const entered = deferred<void>();
    const release = deferred<void>();
    const delayed = observed.runtime.completeSimple(model, context, {
      transport: "sse",
      cacheRetention: "none",
      onPayload: async (payload) => {
        entered.resolve();
        await release.promise;
        return payload;
      },
    });
    let failure: DaybreakSelection | undefined;
    try {
      await entered.promise;
      const reply = await observed.runtime.completeSimple(model, context, { transport: "sse" });
      failure = daybreakSelectionOf(reply);
      expect(failure).toMatchObject({ phase: "unconfirmed", reported: "standard" });
      expect(provider.requests).toHaveLength(1);
    } finally {
      release.resolve();
    }
    expect((await delayed).stopReason).toBe("error");
    expect(provider.requests).toHaveLength(1);
    expect(observed.daybreak.failure).toEqual(failure);
  });

  it.each([true, false])(
    "keeps hosted search's prepared %s choice across the ordinary asynchronous speed boundary",
    async (on) => {
      const { provider, runtime, model, enable } = await fixture();
      enable(on);
      const spec = codexSearchSpec(
        {
          runtime,
          accountId: "acct_work",
          machine: "local",
          owner: "task-work",
          model,
          cwd: "/workspace/project",
          open: async () => {
            throw new Error(
              "This transport check constructs the search spec without opening a session.",
            );
          },
        },
        new SearchCapture(),
      );
      if (spec.binding.backend !== "pi") throw new Error("Codex search must keep its Pi binding.");
      const search = speedRuntime(spec.binding.runtime, spec, () => undefined);
      const prepared = search.completeSimple(model, context, { transport: "sse" });
      // Even the unchanged Standard-speed path awaits before delegating to the account runtime.
      enable(!on);
      const first = await prepared;
      expect(first.stopReason).toBe("stop");
      expect(provider.requests[0]).toMatchObject({
        account: "account-work",
        body: {
          tools: [{ type: "web_search" }],
          tool_choice: "required",
          service_tier: "default",
          store: false,
        },
      });
      expect(provider.requests[0]?.body.access_programs).toEqual(
        on ? { cyber: "daybreak_blue" } : undefined,
      );
      expect(daybreakSelectionOf(first)?.phase).toBe(on ? "confirmed" : undefined);
      const next = await search.completeSimple(model, context, { transport: "sse" });
      expect(next.stopReason).toBe("stop");
      expect(provider.requests).toHaveLength(2);
      expect(provider.requests[1]?.body.access_programs).toEqual(
        on ? undefined : { cyber: "daybreak_blue" },
      );
    },
  );

  it("updates a reused socket's payload and requires fresh confirmation after turning Blue back on", async () => {
    const { provider, runtime, model, enable } = await fixture();
    const options = { transport: "websocket" as const, sessionId: "daybreak-socket" };
    const first = await runtime.completeSimple(model, context, options);
    expect(first.stopReason).toBe("stop");
    enable(false);
    await runtime.completeSimple(model, context, options);
    enable(true);
    provider.report(undefined);
    const last = await runtime.completeSimple(model, context, options);
    expect(provider.socketsOpened()).toBe(1);
    expect(provider.requests.map((request) => request.body.access_programs)).toEqual([
      { cyber: "daybreak_blue" },
      undefined,
      { cyber: "daybreak_blue" },
    ]);
    expect(last.stopReason).toBe("error");
    expect(daybreakSelectionOf(last)?.failure).toBe("unconfirmed");
    expect(daybreakSelectionOf(last)?.requestId).not.toBe(daybreakSelectionOf(first)?.requestId);
  });
});
