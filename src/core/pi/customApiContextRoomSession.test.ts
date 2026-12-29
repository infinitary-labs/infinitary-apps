import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { expect, it } from "vitest";
import {
  customChatCall,
  customChatText,
  sendCustomStream,
} from "../../../tests/helpers/customApiDialect";
import type { SessionEvent, SessionResume } from "../session/session";
import { boundTool } from "../session/tools";
import { input, vault } from "./customApiAccountsFixture";
import { generateCustomApi } from "./customApiProtocol";
import { createCustomApiTransport } from "./customApiTransport";
import { createPiSessionFactory } from "./session";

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
const japanese = "作業ノードで接続が切れたため、処理を再開します。\n";
const answer = "The new log shows intermittent worker timeouts.";

function logs(
  heading: string,
  length: number,
  line = "worker 7: retrying lease renewal after upstream request timed out\n",
): string {
  return (heading + line.repeat(Math.ceil(length / line.length))).slice(0, length);
}

async function gateway(
  mode: "english" | "japanese-reported" | "japanese-unreported" = "english",
  firstInput = 215_000,
) {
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
    const last = JSON.stringify(body.messages.at(-1)?.content);
    const kind = raw.includes("synthetic API connection check")
      ? "check"
      : raw.includes("context summarization assistant")
        ? "summary"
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
    const fromPreviousReply =
      kind === "incoming" &&
      mode === "japanese-reported" &&
      !raw.includes("The earlier incident affected worker leases.");
    const serverCount = (text: string) => {
      const kanaAndKanji =
        text.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu)?.length ?? 0;
      return kanaAndKanji + Math.ceil((text.length - kanaAndKanji) / 4);
    };
    const inputSize = fromPreviousReply
      ? reported.input + reported.output + serverCount(last ?? "")
      : serverCount(JSON.stringify(body.messages));
    const rejected = cap === 1 || (mode !== "english" && inputSize >= limits.context);
    wire.push({
      kind,
      cap,
      status: rejected ? 400 : 200,
      ...(kind === "incoming" ? { keptCheckpoint: raw.includes(checkpoint) } : {}),
    });
    if (rejected) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              cap === 1
                ? "max_tokens value 1 is not supported"
                : "Request exceeds the gateway token budget",
          },
        }),
      );
    } else if (kind === "check") {
      sendCustomStream(
        res,
        raw.includes('"role":"tool"')
          ? customChatText("FIRSTMATE_CUSTOM_API_OK")
          : customChatCall("firstmate_echo", '{"text":"FIRSTMATE_CUSTOM_API_OK"}'),
      );
    } else if (kind === "tool") {
      const call = customChatCall("worker_status", "{}", "status_call");
      const usage = {
        choices: [],
        usage: { prompt_tokens: reported.input, completion_tokens: reported.output },
      };
      sendCustomStream(
        res,
        mode === "japanese-unreported"
          ? call
          : call.replace("data: [DONE]", `data: ${JSON.stringify(usage)}\n\ndata: [DONE]`),
      );
    } else {
      sendCustomStream(
        res,
        customChatText(
          kind === "summary"
            ? "The earlier incident affected worker leases."
            : kind === "incoming"
              ? answer
              : "Checklist ready.",
          mode === "japanese-unreported"
            ? undefined
            : kind === "checkpoint"
              ? reported
              : {
                  input: kind === "earlier" ? firstInput : kind === "recent" ? 254_980 : 44_000,
                  output: 20,
                },
        ),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    wire,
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
) {
  const world = vault();
  const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
  const draft = world.vault.customPrepare({
    ...input(url),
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

const cases = (["english", "japanese-reported", "japanese-unreported"] as const).flatMap((text) =>
  (["prompt", "steer"] as const).map((mode) => ({ text, mode })),
);
it.each(cases)(
  "summarizes and answers the near-window $mode with $text (#3135)",
  async ({ text, mode }) => {
    const lab = await gateway(text);
    const events: SessionEvent[] = [];
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let session: Awaited<ReturnType<typeof openSession>> | undefined;
    try {
      session = await openSession(lab.url, async () => {
        entered.resolve();
        await finish.promise;
      });
      session.subscribe((event) => events.push(event));
      await session.prompt(logs(earlier, text === "japanese-unreported" ? 696_000 : 850_000));
      await session.prompt(logs(recent, 120_000));
      const message =
        text === "english"
          ? logs(incoming, 46_214)
          : logs(incoming, text === "japanese-reported" ? 26_000 : 72_000, japanese);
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
      if (resume.backend !== "pi") throw new Error("Expected a persisted Pi session");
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
      console.info("CONTEXT_ROOM", JSON.stringify({ mode, text, wire, order, turns }));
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
  const lab = await gateway("english", 255_980);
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

it("refuses the oversized Japanese first message without a summary request or loop (#3135 comment)", async () => {
  const lab = await gateway("japanese-unreported");
  let session: Awaited<ReturnType<typeof openSession>> | undefined;
  const events: SessionEvent[] = [];
  try {
    session = await openSession(lab.url, async () => {});
    session.subscribe((event) => events.push(event));
    await session.prompt(logs(incoming, 869_000, japanese));
    const wire = lab.wire.filter(({ kind }) => kind !== "check");
    const outcomes = events.filter(({ type }) => type === "turn_failed" || type === "tool_start");
    console.info("CONTEXT_ROOM", JSON.stringify({ mode: "oversized-first", wire, outcomes }));
    expect(wire).toEqual([]);
    expect(outcomes.filter(({ type }) => type === "tool_start").length).toBeLessThanOrEqual(1);
    expect(outcomes.filter(({ type }) => type === "turn_failed")).toEqual([
      expect.objectContaining({ type: "turn_failed", contextOverflow: true }),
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
        context: { messages: [{ role: "user", content: checkpoint, timestamp: 1 }] },
      });
      lab.wire.length = 0;
      const failure = await generateCustomApi(transport, {
        ...generation,
        protocol,
        maxOutput: requested,
        context: {
          messages: [
            reply,
            { role: "user", content: logs(incoming, 46_214), timestamp: Date.now() },
          ],
        },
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
