import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DECISION_MODEL_CATALOG } from "@shared/decisions";
import { SECRET_GIVE_WORDS } from "@shared/secretGive";
import { SECRETS_WORDS } from "@shared/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { liveVoiceKeys } from "../call/liveVoiceKeys";
import { decisionKeys } from "../decisions/decisionKeys";
import { JevDecisionModel } from "../decisions/jev/jevClient";
import { DecisionKeyStore } from "../decisions/jev/jevKeyStore";
import { searchKeys } from "../search/searchKeys";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { USAGE_CONNECTION_FILE, usageConnection } from "../usageReport/usageConnection";
import type { GiveConnections, SecretGiveEnded, SecretGiveRequest } from "./give";
import { cardOfUse, fixture } from "./settingsTestKit";

// Intent: INF-17634, from the captain's words "the app should NEVER rely on
// the user to do manual steps like this ... the user should only need to grant
// permissions": one Allow gives a kept secret to any other key field. Each
// service tries it first, keeps it only when it works, and names where it is
// sent; a refused key changes nothing. Secrets, its card and confirmation path
// and each service's own code are the real ones; custody and the person's
// confirmation are stand-ins, and each service is a local HTTP server that
// takes one key.
const SECRET = "service-key";
/** What `fixture`'s put keeps under that reference. */
const VALUE = `invented-${SECRET}`;
const TASK = "task-1";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (stops.length) await stops.pop()?.();
});

type Asked = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

/** A service answering each request with `answer`, and noting it. */
async function service(answer: (asked: Asked) => { status: number; body: unknown }) {
  const asked: Asked[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const one = {
        method: request.method ?? "",
        path: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      asked.push(one);
      const { status, body } = answer(one);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stops.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

function home() {
  const heard: SecretGiveEnded[] = [];
  const failures: string[] = [];
  const f = fixture({
    joined: {
      connections: () =>
        ({ holding: () => [], restart: async () => {} }) as never as GiveConnections,
      gave: (_task, ended) => heard.push(ended),
      notGiven: (secret, connection, place) =>
        failures.push(`${secret} to ${connection} (${place})`),
    },
  });
  const db = openInMemoryDatabase();
  const settings = new SettingsStore(db);
  return {
    f,
    heard,
    failures,
    settings,
    root: scratchDir("give-places-"),
    saved: () => JSON.stringify(db.prepare("SELECT key, value FROM settings").all()),
    give: (to: SecretGiveRequest["to"], id = "give") =>
      f.settings
        .commandFor({ task: TASK })
        .give?.({ id, reason: "The service needs its key", secret: SECRET, to }),
    card: () => f.up().find((one) => one.id === cardOfUse(f)),
    ended: (count = 1) => vi.waitFor(() => expect(heard).toHaveLength(count), { timeout: 10_000 }),
    copies: async () => (await f.entries()).filter((entry) => !entry.discoverable),
  };
}
type Home = ReturnType<typeof home>;

/** What a place's own service and code add to a home: how to name it, and one ordinary use with its key. */
type Joined = {
  to: SecretGiveRequest["to"];
  /** The names the card and the asker read. */
  shown: { name: string; field: string };
  /** One ordinary use of the key, through the service's own code. */
  use: () => Promise<unknown>;
  asked: Asked[];
  url: string;
};

/** Each place: its service takes `takes()` alone, wherever that service reads its key. */
const PLACES: Record<string, (h: Home, takes: () => string) => Promise<Joined>> = {
  "web-search": async (h, takes) => {
    const stand = await service(({ headers }) =>
      headers["x-subscription-token"] === takes()
        ? {
            status: 200,
            body: {
              type: "search",
              web: { results: [{ title: "A page", url: "https://example.com/", description: "" }] },
            },
          }
        : { status: 422, body: { error: { code: "SUBSCRIPTION_TOKEN_INVALID" } } },
    );
    const keys = searchKeys({
      keys: h.f.settings,
      settings: h.settings,
      urls: { brave: `${stand.url}/search`, "exa-key": "http://127.0.0.1:9/search" },
    });
    return {
      ...stand,
      to: { place: "web-search", name: "brave" },
      shown: { name: "Brave Search", field: "API key" },
      use: () => keys.search("brave", "otters"),
    };
  },
  "live-voice": async (h, takes) => {
    const stand = await service(({ headers }) =>
      headers["x-goog-api-key"] === takes()
        ? { status: 200, body: { models: [], name: "tokens/one" } }
        : { status: 400, body: { error: { details: [{ reason: "API_KEY_INVALID" }] } } },
    );
    const keys = liveVoiceKeys({ secrets: h.f.settings, settings: h.settings, url: stand.url });
    return {
      ...stand,
      to: { place: "live-voice" },
      shown: { name: "Live voice", field: "Gemini key for live voice" },
      use: () => keys.token(),
    };
  },
  "decision-model": async (h, takes) => {
    const stand = await service(({ headers, body }) => {
      if (headers.authorization !== `Bearer ${takes()}`) return { status: 401, body: {} };
      const { questions } = JSON.parse(body) as {
        questions: Record<string, { criteria: Record<string, string> }>;
      };
      const answers = Object.fromEntries(
        Object.entries(questions).map(([id, { criteria }]) => {
          const choice = Object.keys(criteria)[0] ?? "";
          return [
            id,
            { type: "choice", choice, confidence: 0.95, probabilities: { [choice]: 0.95 } },
          ];
        }),
      );
      return {
        status: 200,
        body: { model: "jev-1.13.0", answers, usage: { input_tokens: 1, output_tokens: 0 } },
      };
    });
    const [jev] = DECISION_MODEL_CATALOG;
    const create = (row: (typeof DECISION_MODEL_CATALOG)[number], key: string) =>
      new JevDecisionModel({ row: row as typeof jev, key: () => key, endpoint: stand.url });
    let on = false;
    const keys = decisionKeys({
      secrets: h.f.settings,
      files: new DecisionKeyStore(h.root),
      settings: h.settings,
      endpoint: () => stand.url,
      gives: {
        create,
        on: () => on,
        shares: () => "Questions can include task details",
        given: () => {
          on = true;
        },
        replaced: () => {},
      },
    });
    return {
      ...stand,
      to: { place: "decision-model", name: "jev" },
      shown: { name: "Jev", field: "API key" },
      use: async () =>
        keys.model(jev, create)?.decide(
          { purpose: "test", use: "kind" },
          { facts: { place: "hall" } },
          {
            door: {
              type: "choice",
              instructions: "Which way?",
              criteria: { left: "to the door", right: "away" },
              abstain: "unclear",
              version: "door1",
            },
          },
          new AbortController().signal,
        ),
    };
  },
  "usage-report": async (h, takes) => {
    const stand = await service(({ headers }) => ({
      status: headers["x-api-key"] === takes() ? 200 : 401,
      body: {},
    }));
    const connection = usageConnection({
      file: join(h.root, USAGE_CONNECTION_FILE),
      keys: h.f.settings,
    });
    return {
      ...stand,
      to: { place: "usage-report", field: "x-api-key", with: { address: stand.url } },
      shown: { name: "Usage reporting", field: "x-api-key" },
      use: async () => {
        await connection.destinations()[0]?.post?.("metrics", { resourceMetrics: [{}] });
        await connection.stop();
      },
    };
  },
};

describe.each(Object.entries(PLACES))("giving a kept secret to %s", (place, join) => {
  it("tries it, keeps it with one Allow, and uses it with no further question", async () => {
    const h = home();
    await h.f.put(SECRET);
    const joined = await join(h, () => VALUE);
    expect(await h.give(joined.to)).toEqual({ give: "give", state: "waiting" });
    // Nothing is tried before the press.
    expect(joined.asked).toEqual([]);
    const card = h.card();
    expect(card?.title).toBe(SECRET_GIVE_WORDS.title(SECRET, joined.shown.name));
    for (const fact of [
      joined.shown.field,
      new URL(joined.url).origin,
      SECRET_GIVE_WORDS.placeUsedValue,
    ])
      expect(card?.body).toContain(fact);

    await h.f.click(SECRET_GIVE_WORDS.allow, card);
    await h.ended();
    expect(h.heard).toEqual([
      {
        give: "give",
        state: "given",
        secret: SECRET,
        place,
        connection: joined.shown.name,
        variable: joined.shown.field,
      },
    ]);
    const copies = await h.copies();
    expect(copies).toEqual([expect.objectContaining({ source: { ref: SECRET, version: 1 } })]);

    const tried = joined.asked.length;
    expect(tried).toBeGreaterThan(0);
    await joined.use();
    expect(joined.asked.length).toBeGreaterThan(tried);
    expect(h.f.confirms()).toBe(1);
    const said = JSON.stringify([h.f.cards, h.heard, h.failures, await h.f.settings.view()]);
    expect(said + h.saved()).not.toContain(VALUE);
  });

  it("keeps nothing when the service refuses it, and says so by name", async () => {
    const h = home();
    await h.f.put(SECRET);
    const joined = await join(h, () => "another-key");
    const before = h.saved();
    await h.give(joined.to);
    await h.f.click(SECRET_GIVE_WORDS.allow, h.card());
    await h.ended();
    expect(h.heard[0]?.state).toBe("failed");
    expect(joined.asked.length).toBeGreaterThan(0);
    await vi.waitFor(() =>
      expect(h.failures).toEqual([`${SECRET} to ${joined.shown.name} (${place})`]),
    );
    expect(await h.copies()).toEqual([]);
    expect(h.saved()).toBe(before);
  });

  it("sends the replaced value once the kept secret is replaced", async () => {
    const h = home();
    await h.f.put(SECRET);
    let takes = VALUE;
    const joined = await join(h, () => takes);
    await h.give(joined.to);
    await h.f.click(SECRET_GIVE_WORDS.allow, h.card());
    await h.ended();
    const kept = (await h.f.entries()).find((entry) => entry.ref === SECRET);
    takes = "a-newer-key";
    await h.f.settings.put({
      ref: SECRET,
      label: SECRET,
      value: takes,
      expectedVersion: kept?.version ?? 0,
      expectedRevision: kept?.revision ?? null,
      environment: "",
    });
    joined.asked.length = 0;
    await joined.use();
    expect(JSON.stringify(joined.asked.map(({ headers, body }) => [headers, body]))).toContain(
      takes,
    );
  });
});

describe("naming where a key goes", () => {
  it("answers an unknown place with every place and what each takes, asking nothing", async () => {
    const h = home();
    await h.f.put(SECRET);
    for (const join of Object.values(PLACES)) await join(h, () => VALUE);
    const answer = await h.give({ place: "list" });
    expect(answer).toMatchObject({ state: "unavailable", refused: "place" });
    for (const place of Object.keys(PLACES)) expect(JSON.stringify(answer)).toContain(place);
    expect(await h.give({ place: "web-search", name: "altavista" })).toMatchObject({
      refused: "place",
    });
    expect(await h.give({ place: "live-voice", field: "token" })).toMatchObject({
      refused: "place",
    });
    expect(h.f.cards).toEqual([]);
  });

  it("gives nothing on Not now, or when the field got another key while the card waited", async () => {
    const h = home();
    await h.f.put(SECRET);
    const joined = await PLACES["live-voice"]?.(h, () => VALUE);
    if (!joined) throw new Error("No live voice place.");
    await h.give(joined.to);
    await h.f.click(SECRETS_WORDS.deny, h.card());
    await h.ended();
    expect(h.heard[0]?.state).toBe("not-given");
    await h.give(joined.to, "again");
    const drawn = h.card();
    h.settings.setLiveVoiceKey("typed-meanwhile");
    await h.f.click(SECRET_GIVE_WORDS.allow, drawn).catch(() => undefined);
    await h.ended(2);
    expect(h.heard[1]?.state).toBe("changed");
    expect(h.settings.getLiveVoiceKey()).toBe("typed-meanwhile");
    expect(joined.asked).toEqual([]);
  });
});
