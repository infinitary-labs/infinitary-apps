/**
 * Issue #3568: a first mate seat on a custom-API connection was clamped to
 * 8,192 output tokens even when the connection was configured for more,
 * and reasoning counts inside that budget, so turns stopped for length
 * with no answer recorded. A real Pi seat against a loopback stub: the
 * seat's request carries the model's configured `maxTokens` on a
 * custom-API provider, and the 8,192 cap on a non-custom provider.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  startStubApi,
  writeAnthropicText,
} from "../../../tests/helpers/anthropicDialect";
import { firstmateTools } from "../../../tests/helpers/firstmateTools";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import type { ModelSession, SessionEvent } from "../session/session";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

const CUSTOM_PROVIDER = "fm-custom-0123456789abcdef";
const CUSTOM_MODEL = "reasoner-1";

let api: StubApi | undefined;
let session: ModelSession | undefined;
afterEach(async () => {
  session?.dispose();
  await session?.closed();
  await catalogRefreshesSettled();
  await api?.close();
  session = undefined;
  api = undefined;
});

async function seatOn(provider: string, id: string, maxTokens: number) {
  api = await startStubApi(() => true);
  api.answer((_request, res) => {
    beginAnthropicStream(res, 16, 0);
    writeAnthropicText(res, 0, "Aye.");
    finishAnthropicStream(res, "end_turn", 16);
  });
  const root = scratchDir("infinitary-pi-seat-custom-output-");
  const modelsPath = join(root, "models.json");
  writeFileSync(
    modelsPath,
    JSON.stringify({
      providers: {
        [provider]: {
          name: "Stub",
          baseUrl: api.url,
          api: "anthropic-messages",
          apiKey: "stub-key",
          models: [{ id, name: "Stub", input: ["text"], maxTokens }],
        },
      },
    }),
  );
  const runtime = await createModelRuntime({
    authPath: join(root, "auth.json"),
    modelsPath,
    catalogBaseUrl: api.url,
  });
  const cwd = join(root, "home");
  mkdirSync(cwd);
  session = await createPiSessionFactory({ agentDir: join(root, "pi") }).open(
    seatSpec({
      cwd,
      sessionsDir: join(root, "sessions"),
      binding: { backend: "pi", runtime },
      model: { provider, id },
      tools: await firstmateTools(),
      requestTimeoutMs: 0,
      turnTimeoutMs: 0,
    }),
  );
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  await session.prompt("hello");
  return events;
}

it("sends a custom-API seat's request with the configured output limit, not the 8,192 cap (issue #3568)", async () => {
  const events = await seatOn(CUSTOM_PROVIDER, CUSTOM_MODEL, 65_536);
  expect(api?.requests.map((request) => request.body.max_tokens)).toEqual([65_536]);
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
  expect(events.filter((event) => event.type === "turn_closed")).toHaveLength(1);
});

it("keeps the 8,192 cap for a seat on a non-custom provider", async () => {
  const events = await seatOn("fm-contract", "stub-1", 32_000);
  expect(api?.requests.map((request) => request.body.max_tokens)).toEqual([8_192]);
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
});
