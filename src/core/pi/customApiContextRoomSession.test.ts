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
import type { SessionEvent } from "../session/session";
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
const answer = "The new log shows intermittent worker timeouts.";

function logs(heading: string, length: number): string {
  const line = "worker 7: retrying lease renewal after upstream request timed out\n";
  return (heading + line.repeat(Math.ceil(length / line.length))).slice(0, length);
}

async function gateway() {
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
          : last?.includes("Check whether the worker is now reachable.")
            ? "tool"
            : raw.includes(incoming.trim())
              ? "incoming"
              : last?.includes(recent.trim())
                ? "recent"
                : "earlier";
    const cap = body.max_tokens;
    wire.push({
      kind,
      cap,
      status: cap === 1 ? 400 : 200,
      ...(kind === "incoming" ? { keptCheckpoint: raw.includes(checkpoint) } : {}),
    });
    if (cap === 1) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "max_tokens value 1 is not supported" } }));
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
        call.replace("data: [DONE]", `data: ${JSON.stringify(usage)}\n\ndata: [DONE]`),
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
          kind === "checkpoint"
            ? reported
            : {
                input: kind === "earlier" ? 215_000 : kind === "recent" ? 254_980 : 44_000,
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

it.each(["prompt", "steer"] as const)(
  "summarizes and answers the near-window %s without sending a one-token request (#3135)",
  async (mode) => {
    const lab = await gateway();
    const world = vault();
    const events: SessionEvent[] = [];
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
    let session: Awaited<ReturnType<typeof factory.open>> | undefined;
    try {
      const draft = world.vault.customPrepare({
        ...input(lab.url),
        models: [{ id: model, ...limits }],
      });
      await world.vault.customCheck(draft.draftId ?? "", model);
      const account = await world.vault.customSave(draft.draftId ?? "", false);
      const runtime = await world.vault.runtimeFor(account.id);
      session = await factory.open({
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
              entered.resolve();
              await finish.promise;
              return { text: "Worker responds to its health check." };
            },
          }),
        ],
        shape: { turns: "rolling", record: { dir: join(world.paths.userData, "sessions") } },
      });
      session.subscribe((event) => events.push(event));
      await session.prompt(logs(earlier, 850_000));
      await session.prompt(logs(recent, 120_000));
      const message = logs(incoming, 46_214);
      if (mode === "prompt") {
        await session.prompt(checkpoint);
        await session.prompt(message);
      } else {
        const running = session.prompt("Check whether the worker is now reachable.");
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
