import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type GenerateImageInput, generateImage } from "../image/imageService";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor, crewmateEvidenceDir } from "../paths";
import { LOCAL_MACHINE_ID, type SessionEvent } from "../session/session";
import { IMAGE_INSTRUCTION } from "./codexImage";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";
import type { ModelRuntime } from "./types";

/**
 * INF-11689's approved plan, part 1: a crewmate's `generate_image` makes one
 * picture in a short Pi session of its own on a Codex account, whose request
 * carries the Codex backend's hosted image tool, and writes it as a new PNG.
 * Each test talks to a local stand-in for the Codex backend's Responses
 * socket, answering in the event shapes the Responses API streams for the
 * hosted image tool: an `image_generation_call` item whose `result` is the
 * picture as base64. The pictures are real PNGs from this repository.
 */

type Request = Record<string, unknown>;
type Reply =
  | { kind: "call"; args: GenerateImageInput }
  | { kind: "picture"; png: Buffer }
  | { kind: "fail"; code: string }
  | { kind: "done" };

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await catalogRefreshesSettled();
});

/** The app's tray icon: 64 x 64, with transparent pixels around its mark. */
const SPRITE = readFileSync(join(__dirname, "../../main/assets/trayIcon.png"));
/** A before-and-after fixture picture: 480 x 270, RGB with no alpha. */
const SCENE = readFileSync(
  join(__dirname, "../../../tests/fixtures/before-after-pictures/d376baa0bcd6124d.png"),
);

function isPicture(request: Request): boolean {
  return (request.tools as { type?: string }[] | undefined)?.[0]?.type === "image_generation";
}

function textOf(input: unknown): string {
  return JSON.stringify(input);
}

/** The Codex backend's socket, answering each request by what it is. */
async function codexBackend(reply: (request: Request, index: number) => Reply) {
  const requests: Request[] = [];
  const server = createServer((_req, res) => res.writeHead(404).end());
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket) =>
    socket.on("message", (data) => {
      const request = JSON.parse(String(data)) as Request;
      requests.push(request);
      const n = requests.length;
      const id = `resp_${n}`;
      const answer = reply(request, n);
      const send = (event: object) => socket.send(JSON.stringify(event));
      send({ type: "response.created", response: { id, status: "in_progress" } });
      if (answer.kind === "fail") {
        send({
          type: "response.failed",
          response: {
            id,
            status: "failed",
            error: { code: answer.code, message: "The request was not completed." },
          },
        });
        return;
      }
      const output: object[] = [];
      if (answer.kind === "call") {
        const item = {
          type: "function_call",
          id: `fc_${n}`,
          call_id: `call_${n}`,
          name: "generate_image",
          arguments: JSON.stringify(answer.args),
          status: "completed",
        };
        send({
          type: "response.output_item.added",
          output_index: 0,
          item: { ...item, arguments: "" },
        });
        send({ type: "response.output_item.done", output_index: 0, item });
        output.push(item);
      }
      if (answer.kind === "picture") {
        const call = {
          type: "image_generation_call",
          id: `ig_${n}`,
          status: "completed",
          background: "transparent",
          output_format: "png",
          quality: "medium",
          size: "1024x1024",
          revised_prompt: "A small fox sprite on a transparent background.",
          result: answer.png.toString("base64"),
        };
        send({
          type: "response.output_item.added",
          output_index: 0,
          item: { type: "image_generation_call", id: call.id, status: "in_progress" },
        });
        send({
          type: "response.image_generation_call.in_progress",
          output_index: 0,
          item_id: call.id,
        });
        send({
          type: "response.image_generation_call.generating",
          output_index: 0,
          item_id: call.id,
        });
        send({
          type: "response.image_generation_call.completed",
          output_index: 0,
          item_id: call.id,
        });
        send({ type: "response.output_item.done", output_index: 0, item: call });
        output.push(call);
      }
      if (answer.kind === "done") {
        const message = {
          type: "message",
          id: `msg_${n}`,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Done.", annotations: [] }],
        };
        send({
          type: "response.output_item.added",
          output_index: 0,
          item: { ...message, content: [] },
        });
        send({
          type: "response.output_text.delta",
          output_index: 0,
          item_id: message.id,
          content_index: 0,
          delta: "Done.",
        });
        send({ type: "response.output_item.done", output_index: 0, item: message });
        output.push(message);
      }
      send({
        type: "response.completed",
        response: {
          id,
          status: "completed",
          output,
          usage:
            answer.kind === "picture"
              ? {
                  input_tokens: 900,
                  output_tokens: 60,
                  output_tokens_details: { reasoning_tokens: 8 },
                }
              : { input_tokens: 30_000, output_tokens: 40 },
          // The Responses API reports the image tool's own tokens apart from the turn's.
          ...(answer.kind === "picture"
            ? {
                tool_usage: {
                  image_gen: {
                    input_tokens: 70,
                    input_tokens_details: { image_tokens: 0, text_tokens: 70 },
                    output_tokens: 1400,
                    total_tokens: 1470,
                  },
                },
              }
            : {}),
        },
      });
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const store = join(scratchDir("codex-image-"), "store");
  mkdirSync(store, { recursive: true });
  // The service reads the account from the sign-in's claims; this one is made up.
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "account-1" } };
  const signIn = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2lnbmVk`;
  writeFileSync(
    join(store, "models.json"),
    JSON.stringify({ providers: { "openai-codex": { baseUrl: url, apiKey: signIn } } }),
  );
  const runtime = await createModelRuntime({
    authPath: join(store, "auth.json"),
    modelsPath: join(store, "models.json"),
    catalogBaseUrl: url,
  });
  return { requests, runtime };
}

const CODEX = { provider: "openai-codex", id: "gpt-6.1-sol" };

type Booked = { taskId: string; accountId: string; usage: unknown };

/**
 * A crewmate's real Pi session with `generate_image` bound as the crew binds
 * it here: every call makes its picture on the given accounts, the first
 * the crewmate's own.
 */
async function crewmate(runtime: ModelRuntime, accounts = ["acct-codex"]) {
  const root = scratchDir("codex-image-crewmate-");
  const paths = appPathsFor(root);
  const cwd = join(root, "worktrees", "task-1");
  mkdirSync(cwd, { recursive: true });
  const factory = createPiSessionFactory({ agentDir: join(root, "pi") });
  const booked: Booked[] = [];
  const bound: string[] = [];
  const evidenceDir = crewmateEvidenceDir(paths, "task-1");
  const spec = crewmateSessionSpec(
    paths,
    {
      ...crewmateToolDelegate(),
      machineId: LOCAL_MACHINE_ID,
      taskId: "task-1",
      cwd,
      evidenceDir,
      model: CODEX,
      images: true,
      onGenerateImage: (input, signal) =>
        generateImage(
          {
            choice: () => ({}),
            accounts: () =>
              accounts.map((id) => ({
                id,
                enabled: true,
                plan: "plus",
                spent: false,
                onCredits: false,
              })),
            bind: async (accountId) => {
              bound.push(accountId);
              return { backend: "pi", accountId, runtime };
            },
            open: factory.open,
            model: () => CODEX,
            recordUsage: ({ taskId, accountId, usage }) =>
              booked.push({ taskId, accountId, usage }),
          },
          {
            taskId: "task-1",
            cwd,
            roots: [cwd, join(evidenceDir, "..")],
            own: accounts[0],
          },
          input,
          signal,
        ),
    },
    { backend: "pi", accountId: accounts[0], runtime },
  );
  const session = await factory.open(spec);
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  closers.push(async () => {
    session.dispose();
    await session.closed();
  });
  return { spec, session, events, cwd, booked, bound };
}

/** What the crewmate's request after the call read back, as text and pictures. */
function answerOf(requests: Request[]) {
  const last = requests.at(-1) as Request;
  const output = (last.input as { type: string; output?: unknown }[]).find(
    (item) => item.type === "function_call_output",
  );
  return { text: textOf(output?.output), images: textOf(last.input) };
}

describe("a crewmate's generate_image on a Codex plan", () => {
  it("makes the picture in a session of its own and writes it as a new PNG", async () => {
    const args = {
      prompt: "A small fox sprite, flat colors, on a transparent background",
      path: "art/fox.png",
      size: "1024x1024",
      background: "transparent",
    } as const;
    const { requests, runtime } = await codexBackend((request, n) =>
      isPicture(request)
        ? { kind: "picture", png: SPRITE }
        : n === 1
          ? { kind: "call", args }
          : { kind: "done" },
    );
    const { spec, session, events, cwd, booked } = await crewmate(runtime);
    expect(spec.instructions.base).toContain(
      "You can make pictures with your `generate_image` tool",
    );

    await session.prompt("Draw the fox sprite for the game.");

    expect(requests.map(isPicture)).toEqual([false, true, false]);
    const picture = requests[1] as Request;
    // The hosted tool, required, a PNG at the asked size and background, nothing stored.
    expect(picture.tools).toEqual([
      {
        type: "image_generation",
        model: "gpt-image-2",
        output_format: "png",
        background: "transparent",
        size: "1024x1024",
      },
    ]);
    expect(picture.tool_choice).toBe("required");
    expect(picture.store).toBe(false);
    expect(picture.previous_response_id).toBeUndefined();
    // Only the instruction and the prompt go: no working copy, no conversation.
    const input = picture.input as { role: string; content: unknown }[];
    expect(input.map((item) => item.role)).toEqual(["developer", "user"]);
    expect(textOf(input[0]?.content)).toContain(IMAGE_INSTRUCTION);
    expect(input[1]?.content).toEqual([{ type: "input_text", text: args.prompt }]);
    expect(textOf(picture)).not.toContain(cwd);
    expect(textOf(picture)).not.toContain("Draw the fox sprite for the game");

    // The file is the picture, byte for byte, and the crewmate reads its facts and sees it.
    expect(readFileSync(join(cwd, "art/fox.png")).equals(SPRITE)).toBe(true);
    const answered = answerOf(requests);
    expect(answered.text).toContain(
      'generate_image made \\"art/fox.png\\": 64 x 64 PNG, with transparent pixels.',
    );
    expect(answered.images).toContain(SPRITE.toString("base64"));
    expect(
      events.find((event) => event.type === "tool_end" && event.toolName === "generate_image"),
    ).toMatchObject({ isError: false });
    // What the picture's request spent, the turn's 900 in and 60 out and the
    // image tool's own 70 in and 1,400 out, is booked on its account, under the task.
    expect(booked).toEqual([
      {
        taskId: "task-1",
        accountId: "acct-codex",
        usage: expect.objectContaining({ input: 970, output: 1460 }),
      },
    ]);
  });

  it("sends the reference pictures it names, and says an opaque picture is opaque", async () => {
    const args = { prompt: "The same scene at night", path: "night.png", references: ["day.png"] };
    const { requests, runtime } = await codexBackend((request, n) =>
      isPicture(request)
        ? { kind: "picture", png: SCENE }
        : n === 1
          ? { kind: "call", args }
          : { kind: "done" },
    );
    const { session, cwd } = await crewmate(runtime);
    writeFileSync(join(cwd, "day.png"), SCENE);

    await session.prompt("Make the night version of the scene.");

    const sent = textOf(requests[1]);
    expect(sent).toContain(`data:image/png;base64,${SCENE.toString("base64")}`);
    expect(answerOf(requests).text).toContain(
      'generate_image made \\"night.png\\": 480 x 270 PNG, fully opaque.',
    );
  });

  it("never replaces a file, and sends nothing when the path is taken", async () => {
    const { requests, runtime } = await codexBackend((_request, n) =>
      n === 1 ? { kind: "call", args: { prompt: "A fox", path: "fox.png" } } : { kind: "done" },
    );
    const { session, cwd, bound } = await crewmate(runtime);
    writeFileSync(join(cwd, "fox.png"), "kept");

    await session.prompt("Draw a fox.");

    expect(requests.map(isPicture)).toEqual([false, false]);
    expect(bound).toEqual([]);
    expect(readFileSync(join(cwd, "fox.png"), "utf8")).toBe("kept");
    expect(answerOf(requests).text).toContain(
      'generate_image made nothing: \\"fox.png\\" already exists; name a new file.',
    );
  });

  it("writes nothing outside the working copy and task folder", async () => {
    const outside = join(scratchDir("codex-image-outside-"), "fox.png");
    const { requests, runtime } = await codexBackend((_request, n) =>
      n === 1 ? { kind: "call", args: { prompt: "A fox", path: outside } } : { kind: "done" },
    );
    const { session } = await crewmate(runtime);

    await session.prompt("Draw a fox.");

    expect(requests.map(isPicture)).toEqual([false, false]);
    expect(existsSync(outside)).toBe(false);
    expect(answerOf(requests).text).toContain("is outside your working copy and task folder");
  });

  it("answers a declined prompt in fixed words, and tries no other account", async () => {
    const { requests, runtime } = await codexBackend((request, n) =>
      isPicture(request)
        ? { kind: "fail", code: "moderation_blocked" }
        : n === 1
          ? { kind: "call", args: { prompt: "A fox", path: "fox.png" } }
          : { kind: "done" },
    );
    const { session, cwd, bound } = await crewmate(runtime, ["acct-a", "acct-b"]);

    await session.prompt("Draw a fox.");

    expect(bound).toEqual(["acct-a"]);
    expect(existsSync(join(cwd, "fox.png"))).toBe(false);
    const { text } = answerOf(requests);
    expect(text).toContain(
      "generate_image made nothing: OpenAI declined this prompt or its reference pictures; change them and try again.",
    );
    expect(text).not.toContain("The request was not completed");
  });

  it("passes a limited account's call to the next account", async () => {
    let pictures = 0;
    const { requests, runtime } = await codexBackend((request, n) => {
      if (isPicture(request)) {
        pictures += 1;
        return pictures === 1
          ? { kind: "fail", code: "usage_limit_reached" }
          : { kind: "picture", png: SPRITE };
      }
      return n === 1
        ? { kind: "call", args: { prompt: "A fox", path: "fox.png" } }
        : { kind: "done" };
    });
    const { session, cwd, bound } = await crewmate(runtime, ["acct-a", "acct-b"]);

    await session.prompt("Draw a fox.");

    expect(bound).toEqual(["acct-a", "acct-b"]);
    expect(readFileSync(join(cwd, "fox.png")).equals(SPRITE)).toBe(true);
    expect(requests.filter(isPicture)).toHaveLength(2);
  });
});
