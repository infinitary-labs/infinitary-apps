import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  writeAnthropicText,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import {
  customChatCall,
  customChatText,
  sendCustomStream,
} from "../../../tests/helpers/customApiDialect";
import { deferred } from "../../../tests/helpers/deferred";
import { chatRefusal, startOpenRouterStandIn } from "../../../tests/helpers/openRouterStandIn";
import type { SessionEvent, SessionResume } from "../session/session";
import { boundTool } from "../session/tools";
import { input, vault } from "./customApiAccountsFixture";
import { generateCustomApi } from "./customApiProtocol";
import { createCustomApiTransport } from "./customApiTransport";
import { createPiSessionFactory } from "./session";

// A connection at openrouter.ai keeps its real name here, and that name answers this computer.
vi.mock("node:dns/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...real,
    lookup: (name: string, options: never) =>
      name === "openrouter.ai"
        ? Promise.resolve([{ address: "127.0.0.1", family: 4 }])
        : real.lookup(name, options),
  };
});

// #3135: 255,029 + ceil(46,214 / 3.5) = 268,233. Pi's 4,096-token margin
// leaves no room, even though the previous reply is below 255,616.
const model = "operator-model";
const limits = { context: 272_000, output: 128_000 };
const reported = { input: 255_009, output: 20 };
const earlier = "Review this earlier service incident.\n";
const recent = "Review the follow-up service incident.\n";
const checkpoint = "Confirm the operator's checklist before the next log extract.";
const incoming = "Review the new service log.\n";
const toolPrompt = "Check whether the worker is now reachable.";
const answer = "The new log shows intermittent worker timeouts.";

function logs(heading: string, length: number): string {
  const line = "worker 7: retrying lease renewal after upstream request timed out\n";
  return (heading + line.repeat(Math.ceil(length / line.length))).slice(0, length);
}

type Protocol = "openai-completions" | "anthropic-messages";

async function gateway(firstInput = 215_000) {
  // The server's trouble while it lasts: every request, or the summary alone, ends with this status.
  let trouble: { status: number; summaryOnly?: true } | undefined;
  const wire: { kind: string; cap: number; status: number; keptCheckpoint?: boolean }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as {
      messages: { role: string; content?: string }[];
      max_tokens: number;
    };
    const inMessages = req.url?.endsWith("/messages") === true;
    const last = JSON.stringify(body.messages.at(-1)?.content);
    const kind = raw.includes("synthetic API connection check")
      ? "check"
      : raw.includes("context summarization assistant")
        ? "summary"
        : raw.includes("Reply with OK.")
          ? "question"
          : last?.includes(checkpoint)
            ? "checkpoint"
            : last?.includes(toolPrompt)
              ? "tool"
              : raw.includes(incoming.trim())
                ? "incoming"
                : last?.includes(recent.trim())
                  ? "recent"
                  : "earlier";
    const cap = body.max_tokens;
    const status =
      trouble && (kind === "summary" || !trouble.summaryOnly)
        ? trouble.status
        : cap === 1
          ? 400
          : 200;
    wire.push({
      kind,
      cap,
      status,
      ...(kind === "incoming" ? { keptCheckpoint: raw.includes(checkpoint) } : {}),
    });
    const usage =
      kind === "checkpoint" || kind === "tool"
        ? reported
        : {
            input: kind === "earlier" ? firstInput : kind === "recent" ? 254_980 : 44_000,
            output: 20,
          };
    const words =
      kind === "summary"
        ? "The earlier incident affected worker leases."
        : kind === "incoming"
          ? answer
          : "Checklist ready.";
    if (status !== 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              status === 400 ? "max_tokens value 1 is not supported" : "The gateway is closed.",
          },
        }),
      );
    } else if (inMessages) {
      beginAnthropicStream(res, usage.input, wire.length);
      const call =
        kind === "check" && !raw.includes('"tool_result"')
          ? { name: "firstmate_echo", args: { text: "FIRSTMATE_CUSTOM_API_OK" } }
          : kind === "tool"
            ? { name: "worker_status", args: {} }
            : undefined;
      if (call) writeAnthropicToolUse(res, 0, { id: `toolu_${wire.length}`, ...call });
      else writeAnthropicText(res, 0, kind === "check" ? "FIRSTMATE_CUSTOM_API_OK" : words);
      finishAnthropicStream(res, call ? "tool_use" : "end_turn", usage.output);
    } else if (kind === "check") {
      sendCustomStream(
        res,
        raw.includes('"role":"tool"')
          ? customChatText("FIRSTMATE_CUSTOM_API_OK")
          : customChatCall("firstmate_echo", '{"text":"FIRSTMATE_CUSTOM_API_OK"}'),
      );
    } else if (kind === "tool") {
      const call = customChatCall("worker_status", "{}", "status_call");
      const counts = {
        choices: [],
        usage: { prompt_tokens: usage.input, completion_tokens: usage.output },
      };
      sendCustomStream(
        res,
        call.replace("data: [DONE]", `data: ${JSON.stringify(counts)}\n\ndata: [DONE]`),
      );
    } else sendCustomStream(res, customChatText(words, usage));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    wire,
    fails: (status: number, summaryOnly?: true) => {
      trouble = { status, ...(summaryOnly ? { summaryOnly } : {}) };
    },
    recovers: () => {
      trouble = undefined;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function openSession(
  url: string,
  checkWorker: () => Promise<void>,
  selectedLimits = limits,
  resume?: SessionResume,
  protocol: Protocol = "openai-completions",
) {
  const world = vault();
  const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
  const draft = world.vault.customPrepare({
    ...input(url, protocol),
    models: [{ id: model, ...selectedLimits }],
  });
  await world.vault.customCheck(draft.draftId ?? "", model);
  const account = await world.vault.customSave(draft.draftId ?? "", false);
  const runtime = await world.vault.runtimeFor(account.id);
  return factory.open({
    machine: "local",
    owner: "incident-review",
    cwd: world.paths.userData,
    binding: { backend: "pi", accountId: account.id, runtime },
    model: { provider: account.providerId, id: model },
    thinking: { level: "off" },
    instructions: { base: "Help the operator review service incidents." },
    builtins: "none",
    tools: [
      boundTool({
        name: "worker_status",
        label: "Worker status",
        description: "Read the status of the worker being investigated",
        parameters: Type.Object({}),
        run: async () => {
          await checkWorker();
          return { text: "Worker responds to its health check." };
        },
      }),
    ],
    shape: { turns: "rolling", record: { dir: join(world.paths.userData, "sessions"), resume } },
  });
}

it.each(["prompt", "steer"] as const)(
  "summarizes and answers the near-window %s (#3135)",
  async (mode) => {
    const lab = await gateway();
    const events: SessionEvent[] = [];
    const entered = deferred<void>();
    const finish = deferred<void>();
    let session: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      session = await openSession(lab.url, async () => {
        entered.resolve();
        await finish.promise;
      });
      session.subscribe((event) => events.push(event));
      await session.prompt(logs(earlier, 850_000));
      await session.prompt(logs(recent, 120_000));
      const message = logs(incoming, 46_214);
      if (mode === "prompt") {
        await session.prompt(checkpoint);
        await session.prompt(message);
      } else {
        const running = session.prompt(toolPrompt);
        try {
          await Promise.race([entered.promise, running]);
          await session.steer(message);
        } finally {
          finish.resolve();
          await running;
        }
      }
      const turns = events.flatMap((event) =>
        event.type === "turn_failed"
          ? [`turn_failed: ${event.error}`]
          : event.type === "turn_closed" && event.text
            ? [event.text]
            : [],
      );
      const wire = lab.wire.filter(({ kind }) => kind !== "check");
      const resume = session.resume();
      if (resume?.backend !== "pi") throw new Error("Expected a persisted Pi session");
      const order = parseSessionEntries(readFileSync(resume.sessionFile, "utf8")).flatMap(
        (entry) => {
          if (entry.type === "compaction") return ["summary"];
          return entry.type === "message" &&
            entry.message.role === "user" &&
            JSON.stringify(entry.message.content).includes(incoming.trim())
            ? ["incoming"]
            : [];
        },
      );
      console.info("CONTEXT_ROOM", JSON.stringify({ mode, wire, order, turns }));
      expect(wire.map(({ kind, status }) => [kind, status])).toEqual([
        ["earlier", 200],
        ["recent", 200],
        [mode === "prompt" ? "checkpoint" : "tool", 200],
        ["summary", 200],
        ["incoming", 200],
      ]);
      if (mode === "prompt") {
        expect(wire.at(-1)?.keptCheckpoint).toBe(true);
        expect(order).toEqual(["summary", "incoming"]);
      } else expect(order).toEqual(["incoming", "summary"]);
      expect(events.filter(({ type }) => type === "turn_failed")).toEqual([]);
      expect(turns.at(-1)).toBe(answer);
    } finally {
      if (session) {
        session.dispose();
        await session.closed();
      }
      await lab.close();
    }
  },
);

it("summarizes when reopening on a smaller model despite the old reported count (#3135)", async () => {
  const lab = await gateway();
  let session: Awaited<ReturnType<typeof openSession>> | undefined;
  const events: SessionEvent[] = [];
  try {
    session = await openSession(lab.url, async () => {});
    await session.prompt(logs(earlier, 850_000));
    await session.prompt(logs(recent, 120_000));
    await session.prompt(checkpoint);
    const resume = session.resume();
    session.dispose();
    await session.closed();
    lab.wire.length = 0;
    // 255,029 measured tokens exceed the new window, but the history that
    // goes to the summary still fits. The old count cannot forbid the summary.
    session = await openSession(lab.url, async () => {}, { ...limits, context: 252_000 }, resume);
    session.subscribe((event) => events.push(event));
    await session.prompt(incoming);
    const wire = lab.wire.filter(({ kind }) => kind !== "check");
    const closed = events.filter(({ type }) => type === "turn_closed" || type === "turn_failed");
    console.info("CONTEXT_ROOM", JSON.stringify({ mode: "smaller-window", wire, closed }));
    expect(wire.map(({ kind, status }) => [kind, status])).toEqual([
      ["summary", 200],
      ["incoming", 200],
    ]);
    expect(closed).toEqual([{ type: "turn_closed", text: answer }]);
  } finally {
    if (session) {
      session.dispose();
      await session.closed();
    }
    await lab.close();
  }
});

it("answers a short follow-up when the reported count still leaves reply room (#3135)", async () => {
  const lab = await gateway(255_980);
  let session: Awaited<ReturnType<typeof openSession>> | undefined;
  const events: SessionEvent[] = [];
  try {
    session = await openSession(lab.url, async () => {});
    await session.prompt(logs(earlier, 850_000));
    lab.wire.length = 0;
    session.subscribe((event) => events.push(event));
    await session.prompt(incoming);
    expect(lab.wire.map(({ kind, status }) => [kind, status])).toEqual([["incoming", 200]]);
    expect(events.filter(({ type }) => type === "turn_closed" || type === "turn_failed")).toEqual([
      { type: "turn_closed", text: answer },
    ]);
  } finally {
    if (session) {
      session.dispose();
      await session.closed();
    }
    await lab.close();
  }
});

it.each([
  { protocol: "openai-completions", requested: 1, category: "server", reached: true },
  {
    protocol: "anthropic-messages",
    requested: limits.output,
    category: "context-limit",
    reached: false,
  },
] as const)(
  "reports $category for $protocol with a requested ceiling of $requested (#3135)",
  async ({ protocol, requested, category, reached }) => {
    const lab = await gateway();
    const transport = createCustomApiTransport({
      baseUrl: lab.url,
      mode: "local",
      credential: { kind: "local-no-key" },
    });
    try {
      const generation = {
        protocol: "openai-completions",
        model,
        limits,
        storage: { kind: "no-store" },
      } as const;
      const reply = await generateCustomApi(transport, {
        ...generation,
        context: normalizeContext({
          messages: [{ role: "user", content: checkpoint, timestamp: 1 }],
        }),
      });
      lab.wire.length = 0;
      const failure = await generateCustomApi(transport, {
        ...generation,
        protocol,
        maxOutput: requested,
        context: normalizeContext({
          messages: [
            reply,
            { role: "user", content: logs(incoming, 46_214), timestamp: Date.now() },
          ],
        }),
      }).catch((error: unknown) => error);
      console.info(
        "CONTEXT_ROOM",
        JSON.stringify({ protocol, requested, failure, wire: lab.wire }),
      );
      expect(failure).toMatchObject({ category });
      expect(lab.wire).toEqual(
        reached ? [{ kind: "incoming", cap: 1, status: 400, keptCheckpoint: false }] : [],
      );
    } finally {
      transport.close();
      await lab.close();
    }
  },
);

// The maintainers' review of #3462: docs/inbox.md, "The honest retry", keeps a
// conversation whose provider is down or refuses the account everything.
const troubles = [
  { status: 503, says: "The server could not complete the request." },
  { status: 403, says: "The server refused access. Check the account's permission." },
] as const;
const protocols = ["openai-completions", "anthropic-messages"] as const;
const modes = ["prompt", "steer"] as const;

/** Fill a conversation to the reply floor, then send the long message once the server is in trouble. */
async function sendInTrouble(
  lab: Awaited<ReturnType<typeof gateway>>,
  protocol: Protocol,
  mode: (typeof modes)[number],
  start: () => void,
  { url = lab.url, length = 46_214 } = {},
) {
  const entered = deferred<void>();
  const finish = deferred<void>();
  const events: SessionEvent[] = [];
  const session = await openSession(
    url,
    async () => {
      entered.resolve();
      await finish.promise;
    },
    limits,
    undefined,
    protocol,
  );
  await session.prompt(logs(earlier, 850_000));
  await session.prompt(logs(recent, 120_000));
  if (mode === "prompt") await session.prompt(checkpoint);
  session.subscribe((event) => events.push(event));
  const trouble = () => {
    lab.wire.length = 0;
    start();
  };
  if (mode === "prompt") {
    trouble();
    await session.prompt(logs(incoming, length));
  } else {
    const running = session.prompt(toolPrompt);
    try {
      await Promise.race([entered.promise, running]);
      trouble();
      await session.steer(logs(incoming, length));
    } finally {
      finish.resolve();
      await running;
    }
  }
  return { session, events };
}

it.each(
  troubles.flatMap((trouble) =>
    protocols.flatMap((protocol) => modes.map((mode) => ({ ...trouble, protocol, mode }))),
  ),
)(
  "keeps the conversation when a $protocol server answers everything with $status, for a $mode (#3462)",
  async ({ status, says, protocol, mode }) => {
    const lab = await gateway();
    let session: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      const sent = await sendInTrouble(lab, protocol, mode, () => lab.fails(status));
      session = sent.session;
      const failed = sent.events.filter(({ type }) => type === "turn_failed");
      const file = session.resume();
      const during = lab.wire.splice(0);
      lab.recovers();
      sent.events.length = 0;
      // A prompt goes again whole; a steer the conversation already holds is only pointed at.
      await session.prompt(
        mode === "prompt" ? logs(incoming, 46_214) : "Go on with the message above.",
      );
      const closed = sent.events.filter(
        ({ type }) => type === "turn_closed" || type === "turn_failed",
      );
      console.info(
        "CONTEXT_ROOM",
        JSON.stringify({ status, protocol, mode, failed, during, after: lab.wire, closed }),
      );
      expect(failed).toEqual([
        expect.objectContaining({ type: "turn_failed", error: expect.stringContaining(says) }),
      ]);
      expect(failed[0]).not.toHaveProperty("contextOverflow");
      expect(session.resume()).toEqual(file);
      expect(closed).toEqual([{ type: "turn_closed", text: answer }]);
      expect([...during, ...lab.wire].filter(({ cap }) => cap === 1)).toEqual([]);
    } finally {
      if (session) {
        session.dispose();
        await session.closed();
      }
      await lab.close();
    }
  },
);

// docs/quota.md, "A limit set at OpenRouter": the refusal holds the account until the limit's
// reset, so a turn that ends on its summary must still carry it (the review of #3462).
it.each([
  { what: "a prompt with no reply room", mode: "prompt", length: 46_214 },
  { what: "a steer with no reply room", mode: "steer", length: 46_214 },
  { what: "a prompt past the window", mode: "prompt", length: 180_000 },
] as const)(
  "keeps a spent OpenRouter limit and its reset when the summary fails, for $what (#3462)",
  async ({ mode, length }) => {
    const lab = await gateway();
    const openRouter = await startOpenRouterStandIn(Number(new URL(lab.url).port));
    let session: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      const said = "Budget limit exceeded (daily limit).";
      const sent = await sendInTrouble(
        lab,
        "openai-completions",
        mode,
        () => {
          openRouter.asked.length = 0;
          openRouter.refusal = chatRefusal(403, said, {
            limit_source: "openrouter_key_limit",
            scope: "key_limit",
            limit_usd: 4,
            spend_usd: 4,
            resets_at: "2099-01-02T00:00:00.000Z",
          });
        },
        { url: `http://openrouter.ai:${openRouter.port}/api/v1`, length },
      );
      session = sent.session;
      const ended = sent.events.filter(({ type }) => type === "turn_failed" || type === "turn_end");
      const asked = openRouter.asked.map(({ body }) =>
        body.includes("context summarization assistant") ? "summary" : "other",
      );
      console.info("CONTEXT_ROOM", JSON.stringify({ openRouter: mode, length, ended, asked }));
      expect(asked).toEqual(["summary", "summary"]);
      expect(ended.filter(({ type }) => type === "turn_failed")).toEqual([
        expect.objectContaining({
          cutOff: { class: "no_headroom", spendingLimit: true, resetsAt: Date.UTC(2099, 0, 2) },
          serverReason: said,
        }),
      ]);
      // The summary's own record holds what its requests used, so the turn's end counts none.
      expect(ended.at(-1)).toEqual({ type: "turn_end", taskId: "incident-review" });
    } finally {
      if (session) {
        session.dispose();
        await session.closed();
      }
      await openRouter.close();
      await lab.close();
    }
  },
);

it.each(modes)(
  "ends the conversation when the server refuses only its summary, for a %s (#3462)",
  async (mode) => {
    const lab = await gateway();
    let session: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      const sent = await sendInTrouble(lab, "openai-completions", mode, () => lab.fails(403, true));
      session = sent.session;
      const failed = sent.events.filter(({ type }) => type === "turn_failed");
      const during = lab.wire.splice(0).map(({ kind, status }) => [kind, status]);
      await session.prompt(incoming);
      console.info("CONTEXT_ROOM", JSON.stringify({ mode, failed, during, after: lab.wire }));
      // One summary: its smaller first try, then its whole allowance (docs/custom-api.md).
      expect(during).toEqual([
        ["summary", 403],
        ["summary", 403],
        ["question", 200],
      ]);
      expect(failed).toEqual([
        expect.objectContaining({ contextOverflow: true, summaryRefused: true }),
      ]);
      expect(lab.wire).toEqual([]);
    } finally {
      if (session) {
        session.dispose();
        await session.closed();
      }
      await lab.close();
    }
  },
);
