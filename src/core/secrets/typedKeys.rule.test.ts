import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { SECRET_GIVE_WORDS } from "@shared/secretGive";
import { SECRETS_WORDS } from "@shared/secrets";
import type { SearchService } from "@shared/webSearch";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type SearchKeys, searchKeys } from "../search/searchKeys";
import { home, TASK } from "./givePlacesTestKit";
import { SecretVault, type VaultEntry } from "./vault";

/**
 * The rule of a key a connection and the crew share, checked on every case up
 * to its bound (method bounded; docs/secrets.md, "One key for a connection
 * and your crewmates"):
 *
 * A kept value reaches only the connection named on its row or a program the
 * person allowed, and after Replace no use sends the old value.
 *
 * Bound: two web search services; a start where the person typed one key, or
 * where an earlier version kept both services' equal keys hidden; then every
 * order of two of eight events (`EVENTS`), each connection used once after
 * each; and every start and event once more with each of its first
 * `WRITES` writes of an entry failing, either alone or as the app stops there
 * and starts again. Every case ends in a crewmate's program asking for the
 * first service's secret.
 *
 * Secrets, its cards, the search services' own code and the programs are the
 * real ones; each service is a local server that notes which key reached it.
 * Custody and the person's confirmation are stand-ins.
 */
const A = "brave" satisfies SearchService;
const B = "exa-key" satisfies SearchService;
const SERVICES = [A, B] as const;
type Service = (typeof SERVICES)[number];
const KEY_HEADER: Record<Service, string> = {
  [A]: "x-subscription-token",
  [B]: "x-api-key",
};
/** A secret the person kept before, which a give hands to the first service. */
const OTHER = "another-key";
const OTHER_VALUE = `invented-${OTHER}`;

const STARTS = ["typed", "kept by an earlier version"] as const;
type Start = (typeof STARTS)[number];
const EVENTS = [
  "another key typed",
  "the same key typed for the other service",
  "another key typed for the other service",
  "replaced in Secrets",
  "forgotten in Secrets",
  "removed in Integrations",
  "another secret given",
  "started again",
] as const;
type Event = (typeof EVENTS)[number];
/** No event here writes or removes more entries than this. */
const WRITES = 4;

type Fault = { at: number; stops: boolean; seen: number };
/** The failing write of the case running now; each case has its own. */
const fault = new AsyncLocalStorage<Fault>();
const { put, remove } = SecretVault.prototype;
function failing<Args extends unknown[], T>(
  write: (this: SecretVault, ...args: Args) => Promise<T>,
) {
  return async function (this: SecretVault, ...args: Args): Promise<T> {
    const now = fault.getStore();
    if (now) {
      now.seen += 1;
      if (now.seen === now.at || (now.stops && now.seen > now.at))
        throw new Error("The write failed.");
    }
    return write.apply(this, args);
  };
}

/** What reached each service, by the case its path names. */
const arrived = new Map<string, { service: Service; value: string }[]>();
let origin = "";
const server = createServer((request, response) => {
  const [, id = "", service = ""] = new URL(request.url ?? "", "http://stand.in").pathname.split(
    "/",
  );
  const value = request.headers[KEY_HEADER[service as Service] ?? ""];
  arrived.get(id)?.push({ service: service as Service, value: String(value) });
  request.resume();
  request.on("end", () => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"web":{"results":[]},"results":[]}');
  });
});
beforeAll(async () => {
  vi.spyOn(SecretVault.prototype, "put").mockImplementation(failing(put));
  vi.spyOn(SecretVault.prototype, "remove").mockImplementation(failing(remove));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** What the rule says each service and the person's secrets hold, worked out from the events alone. */
type Expected = { secrets: Map<number, string>; uses: Partial<Record<Service, number>> };
const heldBy = (at: Expected, service: Service) => at.secrets.get(at.uses[service] ?? -1);
const copyOf = (at: Expected): Expected => ({
  secrets: new Map(at.secrets),
  uses: { ...at.uses },
});

async function check(id: string, start: Start, events: readonly Event[], failed?: Fault) {
  const label = JSON.stringify({ start, events, failed });
  const h = home();
  const seen: { service: Service; value: string }[] = [];
  arrived.set(id, seen);
  const values = [OTHER_VALUE];
  const fresh = () => {
    const value = `typed-key-${values.length}`;
    values.push(value);
    return value;
  };
  let search: SearchKeys | undefined;
  const joins = () => {
    search = searchKeys({
      keys: h.f.settings,
      settings: h.settings,
      urls: { [A]: `${origin}/${id}/${A}`, [B]: `${origin}/${id}/${B}` },
    });
  };
  const services = () => {
    if (!search) throw new Error("The services are not joined.");
    return search;
  };
  joins();
  await h.f.put(OTHER);
  const entries = () => h.f.owner().metadata();
  const refOf = (service: Service) =>
    h.settings.getWebSearchKeys().find((each) => each.service === service)?.ref;
  /** The secret a service's own copy names, as its row reads. */
  const secretOf = async (service: Service): Promise<VaultEntry | undefined> => {
    const kept = await entries();
    const source = kept.find((entry) => entry.ref === refOf(service))?.source?.ref;
    return kept.find((entry) => entry.discoverable && entry.ref === source);
  };
  const opened = async (ref: string) => {
    const { vault } = (h.f.owner() as unknown as { ready: { vault: SecretVault } }).ready;
    return (await vault.open(ref))?.value.toString("utf8");
  };

  let now: Expected = { secrets: new Map([[0, OTHER_VALUE]]), uses: {} };
  let made = 0;
  /** What typing this key for a service means: its secret takes it, else the one holding it, else a new one. */
  const typedFor = (at: Expected, service: Service, value: string) => {
    const own = at.uses[service];
    if (own !== undefined) at.secrets.set(own, value);
    else {
      const same = [...at.secrets].find(([, held]) => held === value)?.[0];
      made += 1;
      at.uses[service] = same ?? made;
      at.secrets.set(same ?? made, value);
    }
  };

  const happens = async (event: Event): Promise<Expected> => {
    const next = copyOf(now);
    const own = now.uses[A];
    if (event === "started again") await h.f.restart(joins);
    else if (event === "another key typed" || event === "another key typed for the other service") {
      const service = event === "another key typed" ? A : B;
      const value = fresh();
      typedFor(next, service, value);
      await services().add(service, value);
    } else if (event === "the same key typed for the other service") {
      const value = heldBy(now, A) ?? fresh();
      typedFor(next, B, value);
      await services().add(B, value);
    } else if (event === "removed in Integrations") {
      delete next.uses[A];
      await services().remove(A);
    } else if (event === "another secret given") {
      next.uses[A] = 0;
      const ended = h.heard.length;
      const answer = await h.give({ place: "web-search", name: A }, `give-${ended}`, OTHER);
      // A secret that was forgotten cannot be given.
      if (answer?.state !== "waiting") return now;
      await h.f.click(SECRET_GIVE_WORDS.allow, h.card());
      await h.ended(ended + 1);
      if (h.heard.at(-1)?.state !== "given") return now;
    } else if (own !== undefined) {
      const secret = await secretOf(A);
      if (!secret) throw new Error(`The first service's key has no secret: ${label}`);
      if (event === "forgotten in Secrets") {
        next.secrets.delete(own);
        for (const service of SERVICES) if (next.uses[service] === own) delete next.uses[service];
        await h.f
          .owner()
          .forgetSecret(secret.ref, secret.version, secret.revision)
          .catch(() => false);
      } else {
        const value = fresh();
        next.secrets.set(own, value);
        await h.f.settings
          .put({
            ref: secret.ref,
            label: secret.label,
            value,
            expectedVersion: secret.version,
            expectedRevision: secret.revision,
            environment: "",
          })
          .catch(() => undefined);
      }
    }
    return next;
  };

  /** Each service used once: what reaches it is its own secret's value now, and one of `allowed`. */
  const uses = async (allowed: readonly Expected[], settled: boolean) => {
    const cards = h.f.cards.length;
    for (const service of SERVICES) {
      seen.length = 0;
      await services().search(service, "otters");
      const may = allowed.map((at) => heldBy(at, service));
      expect(may, label).toContain(seen[0]?.value);
      if (seen.length > 0) expect(seen, label).toEqual([{ service, value: seen[0]?.value }]);
      const secret = await secretOf(service);
      if (secret) expect(seen[0]?.value, label).toBe(await opened(secret.ref));
      // Every key in use is one the person sees, once an opening had its turn.
      else if (settled) expect(seen, label).toEqual([]);
    }
    // A connection's own use asks nothing.
    expect(h.f.cards, label).toHaveLength(cards);
  };

  if (start === "typed") {
    const value = fresh();
    typedFor(now, A, value);
    await services().add(A, value);
  } else {
    const value = fresh();
    for (const service of SERVICES) {
      const ref = await h.f.settings.keepHidden({
        label: `The ${service} key`,
        value: Buffer.from(value),
        consumer: "web-search",
      });
      h.settings.addWebSearchService(service, ref ?? "");
      typedFor(now, service, value);
    }
  }
  const moving = start === "kept by an earlier version";
  // The version that moves them opens them first.
  if (moving && !(failed && events[0] === "started again")) await h.f.restart(joins);

  for (const [index, event] of events.entries()) {
    const before = now;
    const last = index === events.length - 1;
    if (!failed || !last) {
      now = await happens(event);
      await uses([now], true);
      continue;
    }
    const after = await fault.run(failed, () => happens(event).catch(() => undefined));
    const either = after ? [before, after] : [before];
    if (!failed.stops) await uses(either, event !== "started again");
    await h.f.restart(joins);
    await uses(either, true);
  }

  // No saved copy, card, answer or view holds a value.
  const view = await h.f.settings.view();
  const everything = JSON.stringify([h.heard, h.failures, h.f.cards, view]) + h.saved();
  for (const value of values) expect(everything, label).not.toContain(value);
  // A secret's copies are never rows of their own.
  expect(
    view.entries.filter(({ kept }) => kept),
    label,
  ).toEqual([]);

  const secret = (await secretOf(A)) ?? (await entries()).find((entry) => entry.discoverable);
  if (secret) await asks(h, secret.ref, (await opened(secret.ref)) ?? "", label);
  arrived.delete(id);
  return failed ? failed.seen >= failed.at : true;
}

/** A crewmate's program has the secret's value only after the person's Allow. */
async function asks(h: ReturnType<typeof home>, ref: string, value: string, label: string) {
  const cwd = await realpath(scratchDir("typed-keys-rule-"));
  const got = join(cwd, "got");
  await writeFile(join(cwd, "use.sh"), `printf %s "$KEY" > "${got}"\n`);
  const cards = h.f.cards.length;
  const asked = await h.f.settings.commandFor({ task: TASK }).inject({
    id: "program",
    reason: "Try the service",
    cwd,
    argv: ["/bin/sh", join(cwd, "use.sh")],
    env: { KEY: ref },
  });
  expect(asked.state, label).toBe("waiting");
  expect(h.f.cards.length, label).toBeGreaterThan(cards);
  await expect(readFile(got, "utf8"), label).rejects.toThrow();
  await h.f.click(SECRETS_WORDS.once, h.card());
  await h.f.ended(asked.request);
  expect(await readFile(got, "utf8"), label).toBe(value);
}

describe("a key a connection and the crew share", () => {
  const run = async (cases: ((id: string) => Promise<boolean>)[]) => {
    let reached = 0;
    // Each case has its own home, and most of its time is its journal reaching the disk.
    const lane = async () => {
      for (let next = cases.pop(); next; next = cases.pop())
        if (await next(`case-${cases.length}`)) reached += 1;
    };
    await Promise.all(Array.from({ length: 16 }, lane));
    return reached;
  };

  it("reaches only its own connection at its newest value, over every order of two events", async () => {
    const cases = STARTS.flatMap((start) =>
      EVENTS.flatMap((first) =>
        EVENTS.map((second) => (id: string) => check(id, start, [first, second])),
      ),
    );
    // 2 starts, 8 events then 8.
    expect(cases).toHaveLength(128);
    await run(cases);
  }, 240_000);

  it("holds when any write of an event fails or the app stops there", async () => {
    const cases = STARTS.flatMap((start) =>
      EVENTS.flatMap((event) =>
        [false, true].flatMap((stops) =>
          Array.from(
            { length: WRITES },
            (_, at) => (id: string) => check(id, start, [event], { at: at + 1, stops, seen: 0 }),
          ),
        ),
      ),
    );
    // 2 starts, 8 events, one failed write or a stop, at each of 4 writes.
    expect(cases).toHaveLength(128);
    const reached = await run(cases);
    // Most events write less than four times; a case whose failure never came says nothing.
    expect(reached).toBeGreaterThan(40);
  }, 240_000);
});
