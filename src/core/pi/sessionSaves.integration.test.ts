import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type Reply,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { answersTool } from "../../../tests/helpers/claudeSeatHarness";
import { holdFile } from "../../../tests/helpers/heldFile";
import { PI_CONTRACT_MODEL, piContractModels } from "../../../tests/helpers/piContractWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import type { ModelSession, SessionEvent, SessionResume } from "../session/session";
import { boundTool } from "../session/tools";
import { SAVED_PICTURE } from "../storage/savedPictures";
import { sessionSaveThread } from "../storage/sessionSaveThread";
import { fixture, input, vault } from "./customApiAccountsFixture";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";
import { UNANSWERED_CALL_TEXT } from "./unansweredCalls";

/**
 * #3070: while other programs write heavily to the same disk, one append to a
 * session file can wait for seconds, and on the main thread each such wait
 * stopped the whole app. The issue's own terms for the fix: the app goes on,
 * a failed write takes the entry back out of memory, a read after a turn ends
 * sees every entry, and closing a conversation loses none of it. The real Pi
 * runtime runs here over a stub API, and a named pipe in the session file's
 * place holds its writes.
 */

const opened: ModelSession[] = [];
let api: StubApi | undefined;
let putBack: (() => Promise<void>) | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await putBack?.();
  putBack = undefined;
  for (const session of opened.splice(0)) {
    session.dispose();
    await session.closed();
  }
  await catalogRefreshesSettled();
  await api?.close();
  api = undefined;
});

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

async function world(work = () => {}) {
  const stub = await startStubApi();
  api = stub;
  stub.answer(works);
  const modelsPath = piContractModels(stub);
  const runtime = await createModelRuntime({
    authPath: join(modelsPath, "..", "auth.json"),
    modelsPath,
    catalogBaseUrl: stub.url,
  });
  const root = scratchDir("infinitary-pi-saves-");
  const cwd = join(root, "home");
  mkdirSync(cwd);
  let calls = 0;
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
            run: () => {
              calls += 1;
              work();
              return { text: "INF-204 is merged and its crewmate is idle." };
            },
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
  return { stub, open, ...(await open()), toolCalls: () => calls };
}

type Entry = { type: string; id: string; parentId?: string | null; message?: { role: string } };
const entriesOf = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Entry);
const rolesOf = (text: string) => entriesOf(text).flatMap(({ message }) => message?.role ?? []);

/** Every entry but the file's first follows the one on the line before it. */
function expectOneChain(text: string): void {
  const [, ...entries] = entriesOf(text);
  expect(entries.map((entry) => entry.parentId)).toEqual([
    null,
    ...entries.slice(0, -1).map((entry) => entry.id),
  ]);
}

/** Resolves once a message of the session's is on its way to disk. */
const saving = (session: ModelSession) =>
  vi.waitUntil(() => session.recordPath({ refresh: true }) instanceof Promise);

/** Makes every save to `file` fail, as no program can append to a folder; returns what ends that. */
function refuseSaves(file: string): () => void {
  renameSync(file, `${file}.aside`);
  mkdirSync(file);
  return () => {
    rmdirSync(file);
    renameSync(`${file}.aside`, file);
  };
}

const TURN = ["user", "assistant", "toolResult", "assistant"];
/** Two turns' messages, after the instructions Pi saves ahead of the first. */
const TWO_TURNS = ["system", ...TURN, ...TURN];
const reads = (events: SessionEvent[]) =>
  events.flatMap((event) => (event.type === "input_read" ? [event.order] : []));

describe("a turn whose session file the disk holds", () => {
  it("waits for its save, and the main thread goes on", async () => {
    const { stub, session, events } = await world();
    await session.prompt("How is the crew?", undefined, "first");
    const file = String(session.recordPath());
    const held = await holdFile(file);
    putBack = held.putBack;
    const asked = stub.requests.length;

    const turn = session.prompt("And now?", undefined, "second");
    // The words reach the thread that saves them, and nothing after them starts.
    await saving(session);
    const refreshed = vi.fn();
    void Promise.resolve(session.recordPath({ refresh: true })).then(refreshed);
    for (let tick = 0; tick < 50; tick += 1) await new Promise((next) => setTimeout(next));
    expect(stub.requests, "the model is asked only once its words are saved").toHaveLength(asked);
    expect(reads(events), "words not saved are not read").toEqual(["first"]);
    expect(refreshed, "a reader that asks for all of it waits").not.toHaveBeenCalled();
    expect(await held.letGo(), "the main thread was free to let the file go").toBe("let go");

    await turn;
    expect(reads(events)).toEqual(["first", "second"]);
    await expect.poll(() => rolesOf(held.text())).toEqual(TWO_TURNS);
    expectOneChain(held.text());
  });

  it("starts no tool before the message that asks for it is saved", async () => {
    const { stub, session, toolCalls } = await world();
    await session.prompt("How is the crew?");
    const file = String(session.recordPath());
    let holding: ReturnType<typeof holdFile> | undefined;
    // The file is held as the model answers, after the prompt's own words are saved.
    stub.answer((request, res) => {
      if (holding) return works(request, res);
      holding = holdFile(file);
      void holding.then(() => works(request, res));
    });
    const before = toolCalls();
    const turn = session.prompt("And now?");
    await vi.waitUntil(() => holding);
    const held = await (holding as unknown as ReturnType<typeof holdFile>);
    putBack = held.putBack;
    await saving(session);
    for (let tick = 0; tick < 50; tick += 1) await new Promise((next) => setTimeout(next));
    expect(toolCalls()).toBe(before);
    expect(await held.letGo()).toBe("let go");
    await turn;
    expect(toolCalls()).toBe(before + 1);
    await expect.poll(() => rolesOf(held.text())).toEqual(TWO_TURNS);
  });
});

it("fails the turn when its save fails, keeps nothing of it, and the next turn goes on from before", async () => {
  const { stub, open: reopen, session, events } = await world();
  await session.prompt("How is the crew?", undefined, "first");
  const file = String(session.recordPath());
  const asked = stub.requests.length;
  const accept = refuseSaves(file);
  await expect(
    session.prompt("Words the disk refused.", undefined, "refused"),
  ).rejects.toMatchObject({ code: "EISDIR" });
  accept();
  expect(stub.requests).toHaveLength(asked);
  expect(reads(events)).toEqual(["first"]);

  await session.prompt("And now?", undefined, "second");
  expect(reads(events)).toEqual(["first", "second"]);
  const open = JSON.stringify(stub.requests.at(-2)?.body.messages);
  expect(open).toContain("And now?");
  expect(open, "the open conversation forgot them too").not.toContain("Words the disk refused.");
  expect(session.servedState()?.prompt?.prefix, "its record counts none of them").toMatchObject({
    messageCount: ["system", ...TURN].length,
  });
  const text = readFileSync(file, "utf8");
  expect(text).not.toContain("Words the disk refused.");
  expect(rolesOf(text)).toEqual(TWO_TURNS);
  expectOneChain(text);

  session.dispose();
  await session.closed();
  const again = await reopen(session.resume());
  await again.session.prompt("And after a restart?");
  const sent = JSON.stringify(stub.requests.at(-2)?.body.messages);
  expect(sent).toContain("And now?");
  expect(sent).not.toContain("Words the disk refused.");
});

it("closes a conversation let go in the middle of a save, and opens it again, only once the file holds it", async () => {
  const { stub, open, session } = await world();
  await session.prompt("How is the crew?");
  const file = String(session.recordPath());
  // Another conversation's held save keeps the thread from this one's, whose file stays readable.
  const other = join(scratchDir("infinitary-pi-other-"), "other.jsonl");
  writeFileSync(other, "");
  const held = await holdFile(other);
  putBack = held.putBack;
  sessionSaveThread().save({ file: other, text: "{}\n" }, () => {});
  const turn = session.prompt("Words on their way to disk.");
  turn.catch(() => {});
  await saving(session);
  const resume = session.resume();
  session.letGoNow?.();
  const closed = vi.fn();
  const closing = session.closed().then(closed);

  const opening = open(resume);
  for (let tick = 0; tick < 50; tick += 1) await new Promise((next) => setTimeout(next));
  expect(readFileSync(file, "utf8")).not.toContain("Words on their way to disk.");
  expect(
    closed,
    "a purge that waits for the close removes no file still to come",
  ).not.toHaveBeenCalled();
  expect(await held.letGo()).toBe("let go");
  await closing;
  const again = await opening;
  await again.session.prompt("And after?");
  expect(JSON.stringify(stub.requests.at(-2)?.body.messages)).toContain(
    "Words on their way to disk.",
  );
  expectOneChain(readFileSync(file, "utf8"));
});

const said = (text: string) => ({
  role: "user" as const,
  content: [{ type: "text" as const, text }],
  timestamp: Date.parse("2026-12-28T09:41:07.312Z"),
});
/** Pi's own record of one conversation, with its first words saved. */
async function conversation() {
  const root = scratchDir("infinitary-pi-overlap-");
  const manager = SessionManager.create(root, join(root, "sessions"));
  manager.appendMessage(said("How is the crew?"), true);
  await manager.whenSaved();
  return { manager, file: String(manager.getSessionFile()) };
}

describe("an entry Pi appends while a message is being saved", () => {
  it("goes in after the message, never ahead of it", async () => {
    const { manager, file } = await conversation();
    const message = manager.appendMessage(said("And now?"), true);
    const saved = manager.whenSaved();
    const note = manager.appendCustomEntry("fm-contract", { version: "2.8" });
    await saved;
    const text = readFileSync(file, "utf8");
    expect(
      entriesOf(text)
        .slice(-2)
        .map(({ id }) => id),
    ).toEqual([message, note]);
    expectOneChain(text);
  });

  it("follows the entry before the message when the message could not be saved", async () => {
    const { manager, file } = await conversation();
    const before = manager.getLeafId();
    const accept = refuseSaves(file);
    const message = manager.appendMessage(said("Words the disk refused."), true);
    const saved = manager.whenSaved();
    const refused = expect(saved).rejects.toThrow("EISDIR");
    // The thread answers while this one is held, and hears of it in the append below.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    accept();
    const note = manager.appendCustomEntry("fm-contract", { version: "2.8" });
    await refused;
    expect(manager.getEntry(message)).toBeUndefined();
    expect(manager.getEntry(note)?.parentId).toBe(before);
    expectOneChain(readFileSync(file, "utf8"));
  });
});

it("leaves a picture to the file once it is saved there, and keeps one the disk refused", async () => {
  const { manager, file } = await conversation();
  // A made picture's first bytes, repeated past the size from which a saved one leaves memory.
  const data = "iVBORw0KGgoAAAANSUhEUgAABOYAAATm".repeat(1_024);
  const shown = () => {
    const picture = { type: "image" as const, data, mimeType: "image/png" };
    return { picture, message: { ...said(""), content: [picture] } };
  };
  const refused = shown();
  const accept = refuseSaves(file);
  manager.appendMessage(refused.message, true);
  await expect(manager.whenSaved()).rejects.toThrow("EISDIR");
  accept();
  expect(SAVED_PICTURE in refused.picture).toBe(false);
  expect(refused.picture.data === data, "the picture still reads").toBe(true);

  const saved = shown();
  manager.appendMessage(saved.message, true);
  await manager.whenSaved();
  expect(SAVED_PICTURE in saved.picture).toBe(true);
  expect(saved.picture.data === data, "the picture reads from its file").toBe(true);
});

/** A conversation whose one tool runs `work`, on Pi's own Anthropic provider. */
async function onPisOwnProvider(work: () => void) {
  const { stub, session, events, toolCalls } = await world(work);
  return { session, events, toolCalls, bodies: () => stub.requests.map(({ body }) => body) };
}

/** The same on a custom API connection, which refuses a conversation with an unanswered call. */
async function onCustomConnection(work: () => void) {
  const server = await fixture();
  server.tools();
  const { vault: accounts, paths } = vault();
  const draft = accounts.customPrepare(input(server.baseUrl));
  await accounts.customCheck(draft.draftId ?? "", "operator-model");
  const account = await accounts.customSave(draft.draftId ?? "", false);
  let calls = 0;
  const session = await createPiSessionFactory({ agentDir: join(paths.userData, "pi") }).open(
    seatSpec({
      cwd: paths.userData,
      sessionsDir: join(paths.userData, "sessions"),
      binding: {
        backend: "pi",
        accountId: account.id,
        runtime: await accounts.runtimeFor(account.id),
      },
      model: { provider: account.providerId, id: "operator-model" },
      tools: [
        boundTool({
          name: "session_echo",
          label: "Echo",
          description: "Says the text again.",
          parameters: Type.Object({ text: Type.String() }),
          run: ({ text }) => {
            calls += 1;
            work();
            return { text };
          },
        }),
      ],
      requestTimeoutMs: 0,
      turnTimeoutMs: 0,
    }),
  );
  opened.push(session);
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  const bodies = () => server.requests.map(({ body }) => body);
  return { session, events, toolCalls: () => calls, bodies };
}

describe.each([
  ["one of Pi's own providers", onPisOwnProvider],
  ["a custom API connection", onCustomConnection],
])("a tool call whose result the disk refused, on %s", (_, open) => {
  const failures = (events: SessionEvent[]) =>
    events.flatMap((event) => (event.type === "turn_failed" ? [event.error] : []));
  /** The first request that carries `words`. */
  const asking = (bodies: unknown[], words: string) =>
    bodies.map((body) => JSON.stringify(body)).find((body) => body.includes(words)) ?? "";

  it("is answered before the next prompt's request, as one whose outcome is unknown", async () => {
    let accept: (() => void) | undefined;
    const { session, events, toolCalls, bodies } = await open(() => {
      accept ??= refuseSaves(String(session.recordPath()));
    });
    await expect(session.prompt("Synthetic tool work")).rejects.toMatchObject({ code: "EISDIR" });
    accept?.();
    expect(toolCalls()).toBe(1);

    await session.prompt("And now?");
    expect(failures(events)).toEqual([]);
    const sent = asking(bodies(), "And now?");
    expect(sent.split(UNANSWERED_CALL_TEXT)).toHaveLength(2);
    expect(sent).not.toContain("No result provided");
    const text = readFileSync(String(session.recordPath()), "utf8");
    expect(rolesOf(text).slice(0, 5)).toEqual([
      "system",
      "user",
      "assistant",
      "toolResult",
      "user",
    ]);
    expectOneChain(text);
  });

  const REFUSED = "EIO: i/o error, write";
  /** A failing disk, which refuses the first results and answers and takes the other messages. */
  const refuseResults = (count: number) => {
    const append = SessionManager.prototype.appendMessage;
    let asked = 0;
    vi.spyOn(SessionManager.prototype, "appendMessage").mockImplementation(function (
      this: SessionManager,
      ...args
    ) {
      if (args[0].role === "toolResult" && asked++ < count)
        throw Object.assign(new Error(REFUSED), { code: "EIO" });
      return append.apply(this, args);
    });
  };
  /** The conversation, whose first tool call hears a steer as it runs. */
  const steered = async () => {
    const talk = await open(() => {
      if (talk.toolCalls() === 1) void talk.session.steer("And this?");
    });
    return talk;
  };

  it("is answered before a steer's request that goes on in the same turn", async () => {
    refuseResults(1);
    const { session, events, bodies } = await steered();
    await session.prompt("Synthetic tool work");
    expect(failures(events)).toEqual([REFUSED]);
    const sent = asking(bodies(), "And this?");
    expect(sent.split(UNANSWERED_CALL_TEXT)).toHaveLength(2);
    expect(sent).not.toContain("No result provided");
    expectOneChain(readFileSync(String(session.recordPath()), "utf8"));
  });

  it("ends the prompt when the disk refuses the answer too, and the next one answers it", async () => {
    refuseResults(2);
    const { session, bodies } = await steered();
    await expect(session.prompt("Synthetic tool work")).rejects.toMatchObject({ code: "EIO" });
    expect(asking(bodies(), "And this?"), "no request goes out with the call unanswered").toBe("");
    expect(session.takeUndeliveredSteers()).toEqual(["And this?"]);

    await session.prompt("And now?");
    const sent = asking(bodies(), "And now?");
    expect(sent.split(UNANSWERED_CALL_TEXT)).toHaveLength(2);
    expect(sent).not.toContain("No result provided");
    expectOneChain(readFileSync(String(session.recordPath()), "utf8"));
  });
});
