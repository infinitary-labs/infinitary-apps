import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { listCustomApiModels } from "./customApiCheck";
import { type CustomApiTransport, createCustomApiTransport } from "./customApiTransport";

const servers: Server[] = [];
const transports: CustomApiTransport[] = [];
beforeEach(() => {
  const home = scratchDir("custom-omlx-home-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("INFINITARY_LOCAL_CODESIGN_DIR", join(home, "signing"));
});
afterEach(async () => {
  for (const client of transports.splice(0)) client.close();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  vi.unstubAllEnvs();
});
async function fixture(handler: (request: IncomingMessage, reply: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  return `http://127.0.0.1:${address.port}/operator/base`;
}

// Outside issue #3987: oMLX's model list names an aliased model only by its
// aliases and states no output size, so every line needed its output typed and
// its real name typed by hand. Its model status states both. The answers below
// are a disposable oMLX 0.8.9's own, serving Qwen3-1.7B-4bit under the alias
// `agentic` with the additional alias `coder`, and an embedding model; paths
// are removed. Added to that reading: a status entry for a model oMLX hides,
// and a gpt-oss-20b-MLX-8bit entry in both answers whose levels the status names.
describe("sizes and real names from oMLX's model status", () => {
  const KEY = "sk-synthetic-omlx-0123456789";
  const LIST = {
    object: "list",
    data: [
      { id: "agentic", model_type: "llm", max_model_len: 40960 },
      { id: "coder", model_type: "llm", max_model_len: 40960 },
      { id: "all-MiniLM-L6-v2-4bit", model_type: "embedding", max_model_len: 512 },
      { id: "gpt-oss-20b-MLX-8bit", model_type: "llm", max_model_len: 131072 },
    ].map((entry) => ({ ...entry, object: "model", created: 1798810438, owned_by: "omlx" })),
  };
  const STATUS = {
    final_ceiling: 0,
    model_count: 4,
    loaded_count: 0,
    models: [
      {
        id: "Qwen3-1.7B-4bit",
        loaded: false,
        estimated_size: 1016484220,
        cluster: null,
        engine_type: "batched",
        model_type: "llm",
        config_model_type: "qwen3",
        model_context_length: 40960,
        thinking_default: true,
        source_type: "local",
        max_context_window: 40960,
        reasoning_levels: ["off", "on"],
        model_alias: "agentic",
        additional_aliases: ["coder"],
        is_favorite: false,
        is_hidden: false,
        max_tokens: 32768,
      },
      {
        id: "all-MiniLM-L6-v2-4bit",
        loaded: false,
        engine_type: "embedding",
        model_type: "embedding",
        config_model_type: "bert",
        model_context_length: 512,
        max_context_window: 512,
        reasoning_levels: [],
        is_favorite: false,
        is_hidden: false,
        max_tokens: 32768,
      },
      {
        id: "Qwen3-32B-4bit",
        model_type: "llm",
        max_context_window: 40960,
        is_hidden: true,
        max_tokens: 32768,
      },
      {
        id: "gpt-oss-20b-MLX-8bit",
        model_type: "llm",
        config_model_type: "gpt_oss",
        max_context_window: 131072,
        reasoning_levels: ["low", "medium", "high"],
        max_tokens: 16384,
      },
    ],
  };
  const LISTED = [
    { id: "agentic", context: 40960, output: 32768 },
    { id: "Qwen3-1.7B-4bit", context: 40960, output: 32768 },
    { id: "coder", context: 40960, output: 32768 },
    // An output not below the context is unknown.
    { id: "all-MiniLM-L6-v2-4bit", context: 512, notChat: true },
    {
      id: "gpt-oss-20b-MLX-8bit",
      context: 131072,
      output: 16384,
      reasoningLevels: ["low", "medium", "high"],
    },
  ];
  // The list alone, as it read before the status was asked.
  const LIST_ONLY = LIST.data.map(({ id, max_model_len }) => ({ id, context: max_model_len }));

  async function omlx(list: unknown, status: (res: ServerResponse) => void) {
    const wire: { path?: string; key: boolean; team?: string }[] = [];
    const base = await fixture((req, res) => {
      wire.push({
        path: req.url,
        key: req.headers.authorization === `Bearer ${KEY}`,
        team: req.headers["x-team"] as string | undefined,
      });
      if (req.url?.endsWith("/models/status")) return status(res);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(list));
    });
    const transport = createCustomApiTransport({
      baseUrl: base,
      mode: "local",
      credential: { kind: "bearer", key: KEY },
      headers: [{ name: "X-Team", value: "synthetic-team", secret: false }],
    });
    transports.push(transport);
    return { wire, transport };
  }
  const json = (body: string) => (res: ServerResponse) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(body);
  };

  it("asks the status once, with the list's key and headers, for sizes, real names, levels and types", async () => {
    const { wire, transport } = await omlx(LIST, json(JSON.stringify(STATUS)));
    expect(await listCustomApiModels(transport)).toEqual(LISTED);
    expect(wire).toEqual([
      { path: "/operator/base/models", key: true, team: "synthetic-team" },
      { path: "/operator/base/models/status", key: true, team: "synthetic-team" },
    ]);
  });

  it("keeps the list's own sizes and adds a real name that breaks the ID rules nowhere", async () => {
    const list = {
      data: [
        { id: "agentic", owned_by: "omlx", max_model_len: 8192, max_output_tokens: 2048 },
        { id: "helper", owned_by: "omlx" },
      ],
    };
    const status = {
      models: [
        { ...STATUS.models[0] },
        { id: `bad\nname`, model_alias: "helper", max_context_window: 4096, max_tokens: 1024 },
      ],
    };
    const { transport } = await omlx(list, json(JSON.stringify(status)));
    expect(await listCustomApiModels(transport)).toEqual([
      { id: "agentic", context: 8192, output: 2048 },
      { id: "Qwen3-1.7B-4bit", context: 8192, output: 2048 },
      { id: "helper", context: 4096, output: 1024 },
    ]);
  });

  it("asks no status for a list oMLX does not own whole", async () => {
    const list = { data: [...LIST.data, { id: "other", object: "model", owned_by: "openai" }] };
    const { wire, transport } = await omlx(list, json(JSON.stringify(STATUS)));
    expect(await listCustomApiModels(transport)).toEqual([...LIST_ONLY, { id: "other" }]);
    expect(wire.map(({ path }) => path)).toEqual(["/operator/base/models"]);
  });

  it("keeps the list as it was when the status is missing, unreadable or echoes the key", async () => {
    const answers: ((res: ServerResponse) => void)[] = [
      (res) => {
        res.writeHead(404);
        res.end("Not Found");
      },
      (res) => {
        res.writeHead(401);
        res.end();
      },
      json("{not json"),
      json(JSON.stringify({ data: STATUS.models })),
      json(JSON.stringify({ models: Array.from({ length: 1001 }, () => STATUS.models[0]) })),
      json(JSON.stringify({ models: [STATUS.models[0]], padding: "x".repeat(1024 * 1024) })),
      json(JSON.stringify({ models: [{ ...STATUS.models[0], id: KEY }] })),
    ];
    for (const answer of answers) {
      const { wire, transport } = await omlx(LIST, answer);
      expect(await listCustomApiModels(transport)).toEqual(LIST_ONLY);
      expect(wire.map(({ path }) => path)).toEqual([
        "/operator/base/models",
        "/operator/base/models/status",
      ]);
    }
  });
});
