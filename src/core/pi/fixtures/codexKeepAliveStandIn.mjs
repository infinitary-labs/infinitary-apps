/**
 * A stand-in for the ChatGPT sign-in's Codex service that streams one long
 * reply and, over a WebSocket, closes a client whose keep-alive answer is late,
 * as the service does. It runs as a worker so that a test holding its own event
 * loop does not hold the provider's.
 */
import { createServer } from "node:http";
import { parentPort, workerData } from "node:worker_threads";
import { WebSocketServer } from "ws";

const { events, perSecond, pingMs, pongMs } = workerData;
const words = Array.from({ length: events }, (_, index) => ` w${index}`);
const item = { type: "message", id: "msg_1", role: "assistant" };

function reply(send, finish) {
  send({ type: "response.created", response: { id: "resp_1", status: "in_progress" } });
  send({ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } });
  send({
    type: "response.content_part.added",
    output_index: 0,
    content_index: 0,
    item_id: item.id,
    part: { type: "output_text", text: "" },
  });
  const started = Date.now();
  let sent = 0;
  const timer = setInterval(() => {
    const due = Math.min(events, Math.floor(((Date.now() - started) / 1000) * perSecond));
    for (; sent < due; sent++)
      send({
        type: "response.output_text.delta",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: words[sent],
      });
    if (sent < events) return;
    clearInterval(timer);
    const done = {
      ...item,
      status: "completed",
      content: [{ type: "output_text", text: words.join(""), annotations: [] }],
    };
    send({ type: "response.output_item.done", output_index: 0, item: done });
    send({
      type: "response.completed",
      response: {
        id: "resp_1",
        status: "completed",
        output: [done],
        usage: { input_tokens: 10, output_tokens: events, total_tokens: events + 10 },
      },
    });
    finish();
  }, 5);
  return () => clearInterval(timer);
}

const server = createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const stop = reply(
      (event) => response.write(`data: ${JSON.stringify(event)}\n\n`),
      () => response.end(),
    );
    response.on("close", stop);
  });
});

new WebSocketServer({ server, perMessageDeflate: { threshold: 0 } }).on("connection", (socket) => {
  socket.on("message", () => {
    let asked = 0;
    const stop = reply(
      (event) => socket.send(JSON.stringify(event)),
      () => {},
    );
    const keepAlive = setInterval(() => {
      if (!asked) {
        asked = Date.now();
        socket.ping();
      } else if (Date.now() - asked > pongMs) {
        stop();
        clearInterval(keepAlive);
        socket._socket.end();
      }
    }, pingMs);
    socket.on("pong", () => {
      asked = 0;
    });
    socket.on("close", () => {
      stop();
      clearInterval(keepAlive);
    });
  });
});

server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
