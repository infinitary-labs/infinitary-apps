import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { beforeEach, expect, it, vi } from "vitest";
import { fixture, input, vault } from "../src/core/pi/customApiAccountsFixture";
import { daybreakSelectionOf } from "../src/core/pi/daybreakRuntime";

const bridge = vi.hoisted(() => ({ base: "", destinations: [] as string[] }));
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: async (hostname: string) => {
    if (hostname !== "api.openai.com") throw new Error("Unexpected fixture hostname");
    return [{ address: "8.8.8.8", family: 4 }];
  },
}));
vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  // The production destination guard still runs; only the socket goes to the
  // disposable server. This checks serialization, not public DNS or TLS trust.
  request: (url: URL, options: RequestOptions, callback: (reply: IncomingMessage) => void) => {
    if (url.origin !== "https://api.openai.com" || !bridge.base)
      throw new Error("No external fixture request is permitted");
    bridge.destinations.push(url.href);
    return httpRequest(
      new URL(url.pathname + url.search, bridge.base),
      {
        ...options,
        lookup: undefined,
      },
      callback,
    );
  },
}));
beforeEach(() => {
  bridge.base = "";
  bridge.destinations = [];
});

// The accepted broader OpenAI scope includes the existing first-party Responses
// connection, without bypassing its credential, storage or output-safety owner.
it.each([
  { label: "confirmed Blue", on: true, report: "daybreak_blue", stop: "stop" },
  { label: "mismatched completion", on: true, report: "standard", stop: "error" },
  { label: "missing completion program", on: true, report: undefined, stop: "error" },
  { label: "off with a caller selection", on: false, report: "standard", stop: "stop" },
])("keeps the direct Responses $label truthful", async ({ label, on, report, stop }) => {
  const api = await fixture();
  bridge.base = api.baseUrl;
  const world = vault();
  const draft = world.vault.customPrepare({
    ...input("https://api.openai.com/v1", "openai-responses"),
    mode: "public",
    unencryptedLocalApproved: false,
  });
  const checked = await world.vault.customCheck(draft.draftId ?? "", "operator-model");
  expect(checked.models[0]?.checked).toBe(true);
  const account = await world.vault.customSave(draft.draftId ?? "", false);
  expect(account.enabled).toBe(true);
  if (on) await world.vault.setDaybreakBlue(account.id, true);
  api.answer("OK");
  api.reportAccessProgram(report);
  const before = api.requests.length;
  const runtime = await world.vault.runtimeFor(account.id);
  const model = runtime.getModel(account.providerId, "operator-model");
  if (!model) throw new Error("The checked fixture model must be available.");
  const events: unknown[] = [];
  const reply = await runtime.completeSimple(
    model,
    { messages: [{ role: "user", content: "Reply with OK.", timestamp: 1796256000000 }] },
    {
      onPayload: (body) => ({
        ...(body as object),
        store: true,
        access_programs: { cyber: "standard", sibling: "kept" },
      }),
      onProviderStreamEvent: (event) => {
        events.push(event);
      },
    },
  );
  expect(api.requests).toHaveLength(before + 1);
  expect(api.requests.at(-1)).toMatchObject({
    path: "/v1/responses",
    authorization: "Bearer opaque-synthetic-secret",
    body: {
      store: false,
      access_programs: { cyber: on ? "daybreak_blue" : "standard", sibling: "kept" },
    },
  });
  expect(bridge.destinations.at(-1)).toBe("https://api.openai.com/v1/responses");
  expect(events).toContainEqual(expect.objectContaining({ type: "response.completed" }));
  expect(reply.stopReason).toBe(stop);
  expect(reply.content).toContainEqual(expect.objectContaining({ type: "text", text: "OK" }));
  expect(JSON.stringify(reply)).not.toContain("opaque-synthetic-secret");
  if (on) {
    const selection = daybreakSelectionOf(reply);
    expect(selection).toMatchObject({
      accountId: account.id,
      requested: true,
      sent: true,
      phase: report === "daybreak_blue" ? "confirmed" : "unconfirmed",
    });
    expect(selection?.reported).toBe(report);
    expect(world.vault.get(account.id)?.daybreakBlue).toBe(true);
  } else expect(daybreakSelectionOf(reply)).toBeUndefined();
  console.log(
    "DAYBREAK_DIRECT_WIRE",
    JSON.stringify({
      scenario: label,
      destination: bridge.destinations.at(-1),
      model: api.requests.at(-1)?.body.model,
      accessPrograms: api.requests.at(-1)?.body.access_programs,
      store: api.requests.at(-1)?.body.store,
      stopReason: reply.stopReason,
      selection: daybreakSelectionOf(reply) ?? null,
      text: reply.content.filter((part) => part.type === "text").map((part) => part.text),
    }),
  );
});
