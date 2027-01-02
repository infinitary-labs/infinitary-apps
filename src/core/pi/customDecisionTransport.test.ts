import { createServer } from "node:http";
import { expect, it } from "vitest";
import { createCustomApiTransport } from "./customApiTransport";

it("sends an approved custom decision question as System One JSON", async () => {
  // The custom decision API uses the same guarded connection as chat, but does not stream.
  const calls: unknown[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({
      method: request.method,
      path: request.url,
      accept: request.headers.accept,
      project: request.headers["x-project-id"],
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        model: "decision-latest",
        answers: { urgent: { type: "noul", probability: 0.79 } },
        usage: { input_tokens: 274, output_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback listener");
    const connection = createCustomApiTransport({
      baseUrl: `http://127.0.0.1:${address.port}/typesafe/v1`,
      mode: "local",
      credential: { kind: "local-no-key" },
      headers: [{ name: "x-project-id", value: "support-triage", secret: true }],
    });
    try {
      const request = {
        model: "decision-latest",
        state: "Please help ASAP.",
        questions: { urgent: { type: "noul", instructions: "Is this urgent?" } },
      };
      const response = await connection.request("systemone", JSON.stringify(request));
      expect(calls).toEqual([
        {
          method: "POST",
          path: "/typesafe/v1/systemone",
          accept: "application/json",
          project: "support-triage",
          authorization: undefined,
          body: request,
        },
      ]);
      expect(await response.json()).toMatchObject({ answers: { urgent: { probability: 0.79 } } });
    } finally {
      connection.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
