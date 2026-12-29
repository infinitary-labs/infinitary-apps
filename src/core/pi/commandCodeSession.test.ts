import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { customChatText, sendCustomStream } from "../../../tests/helpers/customApiDialect";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { questionSessionSpec } from "../session/questionSession";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

/**
 * Command Code's Provider API refuses a generation request with no session ID
 * (400 session_id_required), so Infinitary's Command Code subscription
 * provider sends CommandCode-Session-Id on turns, the way the OpenCode Go
 * provider sends x-opencode-session. A one-shot question session is opened
 * on a Command Code model with only the provider's address moved to a local
 * stand-in.
 */
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await catalogRefreshesSettled();
});

function standIn(onRequest: (headers: IncomingHttpHeaders) => void): Promise<string> {
  const server = createServer((request, response) => {
    if (request.method !== "POST") {
      response.writeHead(503);
      response.end();
      return;
    }
    onRequest(request.headers);
    request.resume();
    request.on("end", () => sendCustomStream(response, customChatText("fix")));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      closers.push(async () => {
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      });
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

async function openSession(baseUrl: string, dir: string, model: string) {
  const authPath = join(dir, "auth.json");
  writeFileSync(
    authPath,
    JSON.stringify({ "command-code": { type: "api_key", key: "sk-studio-by-the-person" } }),
    { mode: 0o600 },
  );
  const modelsPath = join(dir, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers: { "command-code": { baseUrl } } }));
  const runtime = await createModelRuntime({ authPath, modelsPath, catalogBaseUrl: baseUrl });
  return createPiSessionFactory({ agentDir: join(dir, "agent") }).open(
    questionSessionSpec({
      homeDir: dir,
      binding: { backend: "pi", runtime },
      model: { provider: "command-code", id: model },
      instruction: "Answer with one word.",
    }),
  );
}

it("sends the question session's ID as CommandCode-Session-Id, with the account's own key", async () => {
  const seen: IncomingHttpHeaders[] = [];
  const base = await standIn((headers) => seen.push(headers));
  const dir = scratchDir("infinitary-command-code-session-");
  mkdirSync(dir, { recursive: true });
  const session = await openSession(`${base}/provider/v1`, dir, "minimax/minimax-m4");
  try {
    await session.prompt("What kind?");
  } finally {
    session.dispose();
  }
  expect(seen).toHaveLength(1);
  const header = seen[0]?.["commandcode-session-id"];
  expect(typeof header === "string" && header.length > 0).toBe(true);
  expect(seen[0]?.authorization).toBe("Bearer sk-studio-by-the-person");
});
