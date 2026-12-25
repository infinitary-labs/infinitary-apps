import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { frameServedInput, typedWords } from "@shared/servedFrame";
import { Type } from "typebox";
import { afterEach, expect, it } from "vitest";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type Reply,
  type StubApi,
  type StubRequest,
  startStubApi,
  writeAnthropicError,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { answersTool } from "../../../tests/helpers/claudeSeatHarness";
import { PI_CONTRACT_MODEL, piContractModels } from "../../../tests/helpers/piContractWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import type { ModelSession, SessionEvent, SessionResume } from "../session/session";
import { boundTool } from "../session/tools";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

/**
 * A late first mate turn's cut (INF-18587's approved plan) on the real Pi
 * runtime over a stub API: Pi's own context edits reach the request, last
 * through a restart, and are taken back when the provider refuses them.
 */

const LONG = "INF-204 is merged and its crewmate is idle. ".repeat(200);

const opened: ModelSession[] = [];
let api: StubApi | undefined;
afterEach(async () => {
  for (const session of opened.splice(0)) {
    session.dispose();
    await session.closed();
  }
  await catalogRefreshesSettled();
  await api?.close();
  api = undefined;
});

const read = (request: StubRequest | undefined) => JSON.stringify(request?.body.messages ?? []);

/** Each turn calls the tool once, then says which request it was. */
const works: Reply = (request, res) => {
  if (answersTool(request)) {
    answerText(request, res, `Said in request ${request.n}.`);
    return;
  }
  beginAnthropicStream(res, 42, request.n);
  writeAnthropicToolUse(res, 0, { id: `toolu_${request.n}`, name: "crew_status", args: {} });
  finishAnthropicStream(res, "tool_use", 7);
};

const input = (turn: number) =>
  frameServedInput([
    {
      kind: "context",
      body: `[fm-op] context (not the user)\nstate ${turn}\n${"crew row ".repeat(3_000)}`,
    },
    {
      kind: "user",
      origin: "captain",
      body: `[user]\n${typedWords(`Captain's words in turn ${turn}.`)}`,
    },
  ]).text;

async function world() {
  const stub = await startStubApi();
  api = stub;
  stub.answer(works);
  const modelsPath = piContractModels(stub);
  const runtime = await createModelRuntime({
    authPath: join(modelsPath, "..", "auth.json"),
    modelsPath,
    catalogBaseUrl: stub.url,
  });
  const root = scratchDir("infinitary-pi-late-cut-");
  const cwd = join(root, "home");
  mkdirSync(cwd);
  const open = async (resume?: SessionResume) => {
    const session = await createPiSessionFactory({ agentDir: join(root, "pi") }).open(
      seatSpec({
        cwd,
        sessionsDir: join(root, "sessions"),
        binding: { backend: "pi", runtime },
        model: PI_CONTRACT_MODEL,
        tools: [
          boundTool({
            name: "crew_status",
            label: "Crew status",
            description: "What the crew is doing.",
            parameters: Type.Object({}),
            run: () => ({ text: LONG }),
          }),
        ],
        requestTimeoutMs: 0,
        turnTimeoutMs: 0,
        ...(resume ? { resume } : {}),
      }),
    );
    opened.push(session);
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    return { session, events };
  };
  const { session, events } = await open();
  for (let turn = 1; turn <= 8; turn += 1) await session.prompt(input(turn));
  return { stub, open, session, events, file: String(session.recordPath()) };
}

const states = (request: StubRequest | undefined) =>
  [...read(request).matchAll(/\\nstate (\d+)\\n/g)].map(([, turn]) => turn);
const cuts = (events: SessionEvent[]) => events.filter((event) => event.type === "late_cut");

it("serves the turn from the cut conversation in the same session, and again after a restart", async () => {
  const w = await world();
  const whole = read(w.stub.requests.at(-1));
  const before = readFileSync(w.file, "utf8");
  const { sessionId } = w.session;
  expect(await w.session.cutForLateTurn?.()).toBe(true);
  const first = w.stub.requests.length;
  await w.session.prompt(input(9));
  const cut = read(w.stub.requests[first]);
  expect((whole.length - cut.length) / 2.4).toBeGreaterThan(25_000);
  expect(states(w.stub.requests[first])).toEqual(["6", "7", "8", "9"]);
  for (let turn = 1; turn <= 9; turn += 1)
    expect(cut).toContain(`Captain's words in turn ${turn}.`);
  for (let said = 2; said <= 16; said += 2) expect(cut).toContain(`Said in request ${said}.`);
  expect(cut.split("You ran `crew_status`")).toHaveLength(6);
  expect(cut.split(LONG)).toHaveLength(4);
  expect(cuts(w.events)).toEqual([{ type: "late_cut", outcome: "answered" }]);
  expect(w.session.sessionId).toBe(sessionId);
  // Everything the file held stays in it.
  expect(readFileSync(w.file, "utf8").startsWith(before)).toBe(true);

  w.session.dispose();
  await w.session.closed();
  const again = await w.open({ backend: "pi", sessionFile: w.file });
  const next = w.stub.requests.length;
  await again.session.prompt(input(10));
  expect(states(w.stub.requests[next])).toEqual(["6", "7", "8", "9", "10"]);
  expect(read(w.stub.requests[next])).toContain("Captain's words in turn 1.");
});

it("goes back to the whole conversation when the provider refuses the cut one", async () => {
  const w = await world();
  expect(await w.session.cutForLateTurn?.()).toBe(true);
  w.stub.answer((_request, res) =>
    writeAnthropicError(res, 400, { type: "invalid_request_error", message: "refused" }),
  );
  await w.session.prompt(input(9)).catch(() => {});
  expect(cuts(w.events)).toEqual([{ type: "late_cut", outcome: "refused", inputLost: true }]);
  w.session.dispose();
  await w.session.closed();

  // A restart right after it finds the whole conversation, where the owner serves the turn again.
  const again = await w.open({ backend: "pi", sessionFile: w.file });
  w.stub.answer(works);
  const next = w.stub.requests.length;
  await again.session.prompt(input(9));
  expect(states(w.stub.requests[next])).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  expect(read(w.stub.requests[next]).split(LONG)).toHaveLength(9);
});
