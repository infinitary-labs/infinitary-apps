import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { createModelRuntime } from "../../src/core/pi/modelRuntime";
import { readCodexBody } from "./codexDialect";
import { customResponsesText, responseFrame, sendCustomStream } from "./customApiDialect";
import { scratchDir } from "./scratchDirs";

/** Both wire paths share the same provider event fixture, not a replacement Pi adapter. */
export async function daybreakProvider() {
  const requests: {
    body: Record<string, unknown>;
    account: string | undefined;
    transport: string;
  }[] = [];
  let program: string | undefined = "daybreak_blue";
  let socketsOpened = 0;
  const frames = () =>
    customResponsesText("OK", { input: 10, output: 1 }, program)
      .trim()
      .split("\n\n")
      .map((frame) => JSON.parse(frame.slice("data: ".length)));
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      body: JSON.parse(readCodexBody(request.headers, chunks)),
      account: request.headers["chatgpt-account-id"] as string | undefined,
      transport: "sse",
    });
    sendCustomStream(response, frames().map(responseFrame).join(""));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, request) => {
    socketsOpened++;
    socket.on("message", (data) => {
      requests.push({
        body: JSON.parse(String(data)),
        account: request.headers["chatgpt-account-id"] as string | undefined,
        transport: "websocket",
      });
      for (const frame of frames()) socket.send(JSON.stringify(frame));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    report(value: string | undefined) {
      program = value;
    },
    socketsOpened: () => socketsOpened,
    async runtime(accountId: string) {
      const store = join(scratchDir("daybreak-provider-"), "store");
      mkdirSync(store, { recursive: true });
      const claims = { "https://api.openai.com/auth": { chatgpt_account_id: accountId } };
      const key = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2lnbmVk`;
      writeFileSync(
        join(store, "models.json"),
        JSON.stringify({ providers: { "openai-codex": { baseUrl: url, apiKey: key } } }),
      );
      return createModelRuntime({
        authPath: join(store, "auth.json"),
        modelsPath: join(store, "models.json"),
        catalogBaseUrl: url,
      });
    },
    async close() {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
