import { PassThrough, Writable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { EnvironmentError, type EnvironmentSpec, providerFailed } from "../../lib/protocol.ts";
import {
  Api,
  type Found,
  messageIn,
  type NewMachine,
  type Price,
  type Provider,
  type Size,
  type Stream,
  smallest,
  type WithKey,
} from "./provider.ts";

const ADDRESS = "https://api.digitalocean.com";

const USUAL: Size = { cpus: 2, memoryMiB: 4096 };
/** Published sizes, and their full-allocation price in US dollars for an hour. */
const SHAPES = [
  { slug: "mars-1vcpu-1gb", cpus: 1, memoryMiB: 1024, hour: 0.0535 },
  { slug: "mars-2vcpu-2gb", cpus: 2, memoryMiB: 2048, hour: 0.107 },
  { slug: "mars-2vcpu-4gb", cpus: 2, memoryMiB: 4096, hour: 0.126 },
  { slug: "mars-4vcpu-8gb", cpus: 4, memoryMiB: 8192, hour: 0.252 },
  { slug: "mars-16vcpu-32gb", cpus: 16, memoryMiB: 32_768, hour: 1.008 },
] as const;

const shapeOf = ({ cpus, memoryMiB }: Size) =>
  SHAPES.find((one) => one.cpus === cpus && one.memoryMiB === memoryMiB) ?? SHAPES[2];

/**
 * DigitalOcean deletes a sandbox at `expires_at` whether it runs or is paused,
 * and caps `max_timeout_seconds` at a day. The driver's lease is kept inside
 * (`lease: "environment"`), and this is the provider's backstop: a sandbox no
 * command has renewed for a day is gone.
 */
const BACKSTOP_SECONDS = 24 * 60 * 60;
/** The longest stream an exec may last, in seconds. */
const EXEC_SECONDS = 4 * 60 * 60;
/** One message to a command's input holds this much at most. */
const INPUT_BYTES = 1024 * 1024;
const TRIES = 5;

type Listed = {
  sandbox_id: string;
  template: string;
  state: string;
  size_slug?: string;
  created_at: string;
  expires_at?: string;
  max_timeout_seconds?: number;
};

type ExecExit = {
  exit_code?: number;
  status?: string;
  error?: string;
  timed_out?: boolean;
};

type ExecEvent = {
  started?: { exec_id?: string };
  stdout?: string;
  stderr?: string;
  exit?: ExecExit;
  keepalive?: object;
  truncated?: object;
};

type Envelope = { result?: ExecEvent; error?: { message?: string; http_code?: number } };

/**
 * DigitalOcean Sandboxes (`/v2/sandboxes`): microVMs made from a template,
 * paused and resumed by id, and run with `exec` streams. A sandbox carries no
 * tags, so the driver keeps its facts in its own ledger (`tags: false`).
 */
export class DigitalOcean implements Provider {
  readonly name = "digitalocean";
  readonly title = "DigitalOcean";
  readonly template = "base";
  readonly platform = { os: "linux", arch: "amd64" } as const;
  readonly isolation = "vm";
  readonly lease = "environment";
  readonly tags = false;
  readonly longestLeaseSeconds = BACKSTOP_SECONDS;
  readonly #api: Api;
  readonly #withKey: WithKey;
  readonly #address: string;

  constructor(withKey: WithKey, address = ADDRESS) {
    this.#api = new Api(address, (key) => ({ Authorization: `Bearer ${key}` }), withKey);
    this.#withKey = withKey;
    this.#address = address;
  }

  size(asked: EnvironmentSpec["resources"] = {}): Size {
    const { cpus, memoryMiB } = smallest(SHAPES, asked, USUAL);
    return { cpus, memoryMiB };
  }

  price(size: Size): Price {
    const { hour } = shapeOf(size);
    // From the lease's end the sandbox is paused when the app is there, or runs on
    // until its backstop deletes it. The most it can cost is a day at full allocation.
    return { hour, afterLease: hour * (BACKSTOP_SECONDS / 3600) };
  }

  async create({ key, template, size }: NewMachine): Promise<Found> {
    const { body } = await this.#api.ask("/v2/sandboxes", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: {
        template,
        size_slug: shapeOf(size).slug,
        allow_internet_access: true,
        max_timeout_seconds: BACKSTOP_SECONDS,
      },
    });
    const made = (body as { sandbox?: Listed }).sandbox;
    if (!made) throw providerFailed("DigitalOcean made no sandbox", true);
    return foundIn(made);
  }

  async inspect(handle: string): Promise<Found | undefined> {
    const { status, body } = await this.#api.ask(`/v2/sandboxes/${encodeURIComponent(handle)}`, {
      allow: [404],
    });
    if (status === 404) return undefined;
    const listed = (body as { sandbox?: Listed }).sandbox;
    return listed && foundIn(listed);
  }

  async list(tag: string, value: string): Promise<Found[]> {
    return (await this.all()).filter(({ tags }) => tags[tag] === value);
  }

  async all(): Promise<Found[]> {
    const all: Found[] = [];
    let next: string | undefined;
    do {
      const query = new URLSearchParams({ page_size: "100" });
      if (next) query.set("page_token", next);
      const { body } = await this.#api.ask(`/v2/sandboxes?${query}`);
      const page = body as { sandboxes?: Listed[]; next_page_token?: string };
      all.push(...(page.sandboxes ?? []).map(foundIn));
      next = page.next_page_token || undefined;
    } while (next);
    return all;
  }

  async remove(handle: string): Promise<void> {
    await this.#api.ask(`/v2/sandboxes/${encodeURIComponent(handle)}`, {
      method: "DELETE",
      allow: [404],
    });
  }

  async start(handle: string): Promise<void> {
    await this.#api.ask(`/v2/sandboxes/${encodeURIComponent(handle)}/resume`, {
      method: "POST",
    });
    await this.#hold(handle);
  }

  async renew(handle: string): Promise<void> {
    await this.#hold(handle);
  }

  /** Pauses the sandbox and holds it for the backstop from now, never past the day the API allows. */
  async stop(handle: string): Promise<void> {
    const path = `/v2/sandboxes/${encodeURIComponent(handle)}`;
    await this.#api.ask(`${path}/pause`, { method: "POST", allow: [400, 404] });
    await this.#api.ask(path, {
      method: "PATCH",
      body: { max_timeout_seconds: BACKSTOP_SECONDS },
      allow: [404, 409],
    });
  }

  async #hold(handle: string): Promise<void> {
    await this.#api.ask(`/v2/sandboxes/${encodeURIComponent(handle)}`, {
      method: "PATCH",
      body: { max_timeout_seconds: BACKSTOP_SECONDS },
    });
  }

  async open(handle: string, script: string): Promise<Stream> {
    const over = new AbortController();
    const path = `/v2/sandboxes/${encodeURIComponent(handle)}`;
    const response = await this.#started(path, script, over.signal);
    const events = messages(response.body as ReadableStream<Uint8Array>);
    let execId: string | undefined;
    for (;;) {
      const { value, done } = await events.next();
      if (done || !value) {
        over.abort();
        throw providerFailed("DigitalOcean did not start the command", true);
      }
      if (value.started?.exec_id) {
        execId = value.started.exec_id;
        break;
      }
    }
    const id = execId as string;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let lost: Error | undefined;
    let offset = 0;
    let queue = Promise.resolve();
    const send = (bytes: Buffer | undefined, eof = false): Promise<void> => {
      const one = queue.then(async () => {
        const { status, body } = await this.#api.ask(
          `${path}/exec/${encodeURIComponent(id)}/stdin`,
          {
            method: "POST",
            body: {
              ...(bytes && { data: bytes.toString("base64") }),
              offset: String(offset),
              ...(eof && { eof: true }),
            },
            allow: [404, 409],
          },
        );
        if (status === 404 || status === 409) throw new Error("input: closed");
        const accepted = Number((body as { offset?: string } | undefined)?.offset);
        if (Number.isFinite(accepted)) offset = accepted;
        else if (bytes) offset += bytes.length;
      });
      queue = one.catch(() => {});
      return one;
    };
    const stdin = new Writable({
      highWaterMark: INPUT_BYTES,
      write: (chunk: Buffer, _encoding, done) => {
        void send(Buffer.from(chunk)).then(
          () => done(),
          (error: unknown) => {
            if ((error as Error).message === "input: closed") return done(error as Error);
            lost = providerFailed("DigitalOcean lost the command's input", true);
            over.abort();
            done(lost);
          },
        );
      },
      writev: (chunks, done) => {
        const bytes = Buffer.concat(chunks.map(({ chunk }) => chunk as Buffer));
        void send(bytes).then(
          () => done(),
          (error: unknown) => {
            if ((error as Error).message === "input: closed") return done(error as Error);
            lost = providerFailed("DigitalOcean lost the command's input", true);
            over.abort();
            done(lost);
          },
        );
      },
      final: (done) => {
        void send(undefined, true).then(
          () => done(),
          (error: unknown) => {
            if ((error as Error).message === "input: closed") return done();
            lost = providerFailed("DigitalOcean lost the command's input", true);
            over.abort();
            done(lost);
          },
        );
      },
    });
    stdin.on("error", () => {});
    const ended = (async () => {
      try {
        for await (const event of events) {
          if (event.stdout) await written(stdout, event.stdout);
          if (event.stderr) await written(stderr, event.stderr);
          if (event.exit) return exitOf(event.exit);
        }
        throw providerFailed("the stream ended before the command did", true);
      } catch (error) {
        throw lost ?? (over.signal.aborted ? providerFailed("the stream was let go", true) : error);
      } finally {
        stdout.end();
        stderr.end();
        over.abort();
      }
    })();
    ended.catch(() => {});
    return { stdin, stdout, stderr, ended, drop: () => over.abort() };
  }

  /** Starts the exec stream, carrying the key on the request alone. */
  async #started(path: string, script: string, signal: AbortSignal): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await this.#withKey(
          async (key) =>
            fetch(`${this.#address}${path}/exec`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${key}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                argv: ["/bin/sh", "-c", script],
                keep_stdin_open: true,
                timeout_seconds: String(EXEC_SECONDS),
              }),
              redirect: "error",
              signal,
            }),
          (answer) => answer.status === 401,
        );
      } catch (error) {
        if (error instanceof EnvironmentError) throw error;
        if (attempt < TRIES) {
          await pause(attempt * 500);
          continue;
        }
        throw providerFailed("the provider does not answer", true);
      }
      if (response.ok && response.body) return response;
      const said = messageIn(parsed(await response.text().catch(() => "")));
      const { status } = response;
      if (status === 401) throw providerFailed("the provider refused the key", false);
      const again = status === 429 || status === 502 || status === 503 || status === 504;
      if (again && attempt < TRIES) {
        const after = Number(response.headers.get("retry-after"));
        if (!(after > 20)) {
          await pause(after > 0 ? after * 1000 : attempt * 1000);
          continue;
        }
      }
      throw providerFailed(
        `DigitalOcean did not start the command: ${said}`,
        again || status >= 500,
      );
    }
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function foundIn({ sandbox_id, state, size_slug, expires_at }: Listed): Found {
  const shape = SHAPES.find((one) => one.slug === size_slug);
  return {
    handle: sandbox_id,
    tags: {},
    running: state === "SANDBOX_STATE_RUNNING",
    ...(shape && { size: { cpus: shape.cpus, memoryMiB: shape.memoryMiB } }),
    ...(expires_at && { endsAt: expires_at }),
  };
}

function exitOf({ exit_code, error }: ExecExit): number {
  if (typeof exit_code === "number") return exit_code;
  return error ? 1 : 0;
}

async function written(to: PassThrough, base64: string): Promise<void> {
  if (to.write(Buffer.from(base64, "base64")) || to.destroyed) return;
  await new Promise<void>((resolve) => {
    const go = () => {
      to.off("drain", go).off("close", go);
      resolve();
    };
    to.on("drain", go).on("close", go);
  });
}

/**
 * Reads the exec stream's events. Each message is a JSON object holding a
 * `result` or an `error`, as the gateway's stream envelope; a newline, a
 * `data:` prefix or nothing at all may stand before it.
 */
export async function* messages(body: ReadableStream<Uint8Array>): AsyncGenerator<ExecEvent> {
  let held = "";
  const decoder = new TextDecoder();
  const reader = body.getReader();
  try {
    for (;;) {
      for (;;) {
        const start = held.indexOf("{");
        if (start < 0) {
          held = "";
          break;
        }
        if (start > 0) held = held.slice(start);
        const end = endOfObject(held);
        if (end < 0) break;
        const text = held.slice(0, end + 1);
        held = held.slice(end + 1);
        const envelope = JSON.parse(text) as Envelope;
        if (envelope.error) {
          throw providerFailed(
            `DigitalOcean: ${envelope.error.message ?? "the stream failed"}`,
            (envelope.error.http_code ?? 500) >= 500,
          );
        }
        if (envelope.result) yield envelope.result;
      }
      const { value, done } = await reader.read();
      if (done) return;
      held += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Where the JSON object that starts at the first character ends, or -1 while it is incomplete. */
function endOfObject(text: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let at = 0; at < text.length; at++) {
    const letter = text[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (letter === "\\") escaped = true;
      else if (letter === '"') inString = false;
    } else if (letter === '"') inString = true;
    else if (letter === "{") depth++;
    else if (letter === "}") {
      depth--;
      if (depth === 0) return at;
    }
  }
  return -1;
}
