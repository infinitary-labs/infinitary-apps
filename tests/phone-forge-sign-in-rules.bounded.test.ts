import { createHash } from "node:crypto";
import type { ForgeSignInFlow, ForgesView } from "@shared/forges";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type PhoneSignInEvent,
  type PhoneSignInFacts,
  type PhoneSignInOutput,
  signInPage,
} from "../src/renderer/src/settings/phoneSignIn";

/**
 * Bounded check of three rules a phone keeps with the sign-ins to where
 * projects live:
 *
 * 1. A phone sends a request to sign in to a host, or out of one, only after
 *    its owner confirmed that one request.
 * 2. A key typed on a phone leaves only in the one request its owner confirmed
 *    for it, to the host on screen as it was typed, and never enters the script.
 * 3. A phone stops no code it has read is someone else's.
 *
 * It runs every order of the events below, of any length, in which the owner
 * is asked at most ASKS times, one project comes to wait and one other person
 * starts a code, on the step that ships (`signInPage`). The home and the app's
 * own hold on the typed key stand in here: PhoneSubscriptionsTests.swift and
 * PhoneSubscriptionsTest.kt read the apps' hold. Orders that reach one same
 * standing are followed once.
 */
const ASKS = 2;
const GITHUB = "github.com";
const ONE = "one.example.com";
const TWO = "two.example.com";
const CARD = "setup-card";
const HELD = new Set([
  "inf:forges:sign-in",
  "inf:forges:sign-in-browser",
  "inf:forges:sign-in-key",
  "inf:forges:sign-out",
]);

const MOVES = [
  "github",
  "one",
  "two",
  "manage",
  "sign-out",
  "add-project",
  "go",
  "retry",
  "cancel",
  "close",
  "key",
  "yes",
  "stale-yes",
  "no",
  "deliver",
  "lose",
  "overtake",
  "read",
  "reached",
  "approve",
  "other-starts",
] as const;
type Move = (typeof MOVES)[number];

type Request = { id: string; channel: string; args: unknown[] };
type Ask = { id: string; request: string; typed?: string; yes: boolean; sent: boolean };

type World = {
  out: PhoneSignInOutput;
  names: number;
  /** What this phone last read of the home's sign-ins. */
  read: ForgesView;
  home: {
    signIns: { host: string; since: number }[];
    flow: ForgeSignInFlow | null;
    waits: boolean;
  };
  made: number;
  codes: number;
  /** The letters of the code someone else started. */
  others?: string;
  toHome: Request[];
  asks: Ask[];
  open: string[];
  /** The key the app holds: what was typed, the host on screen then, and the ask it goes with. */
  key?: { text: string; host: string; ask?: string };
  typed: { text: string; host: string }[];
  added: boolean;
  broken: string[];
  reached: string[];
};

const view = ({ home }: Pick<World, "home">): ForgesView =>
  ({
    signIns: home.signIns.map(({ host, since }) => ({
      host,
      name: host,
      login: "octo",
      state: since > 1 ? "ok" : "needs_reauth",
      since,
      ...(host === GITHUB ? {} : { server: { kind: "github", name: "GitHub Enterprise" } }),
    })),
    hosts: [{ host: GITHUB, name: "GitHub", tab: "https://github.com" }],
    servers: [{ kind: "github", name: "GitHub Enterprise" }],
    flow: home.flow,
    ended: null,
    waiting: home.waits ? [{ card: CARD, project: "private", host: ONE, since: 1 }] : [],
  }) as unknown as ForgesView;

function start(): World {
  const home: World["home"] = {
    signIns: [
      { host: ONE, since: 1 },
      { host: TWO, since: 1 },
    ],
    flow: null,
    waits: false,
  };
  return {
    out: { state: { at: "closed", cancels: [] }, step: null, effects: [] },
    names: 0,
    read: view({ home }),
    home,
    made: 1,
    codes: 0,
    toHome: [],
    asks: [],
    open: [],
    typed: [],
    added: false,
    broken: [],
    reached: [],
  };
}

const facts = (world: World): PhoneSignInFacts => ({
  home: "harbor",
  takes: true,
  canChange: true,
  reached: true,
  accounts: [],
  providers: [],
  devices: [],
  forges: world.read,
});

function happen(world: World, event: Record<string, unknown>): void {
  world.names += 1;
  const fresh = `n${world.names}`;
  const input = { state: world.out.state, event: { fresh, ...event }, facts: facts(world) };
  world.out = signInPage(input as { event: PhoneSignInEvent } & typeof input);
  for (const effect of world.out.effects) {
    if (effect.do === "confirm") {
      const { pending } = world.out.state;
      world.asks.push({
        id: effect.id,
        request: JSON.stringify(pending?.id === effect.id ? pending.request : null),
        yes: false,
        sent: false,
      });
      world.open.push(effect.id);
      if (effect.typed && world.key) world.key.ask = effect.id;
      else delete world.key;
    }
    if (effect.do === "send") leave(world, effect);
  }
  if (!world.out.step?.field?.held) delete world.key;
  if (world.typed.some(({ text }) => JSON.stringify(world.out).includes(text)))
    world.broken.push("the script held a typed key");
}

/** One request leaves the phone. */
function leave(world: World, effect: Request & { typed?: string }): void {
  const { id, channel } = effect;
  let { args } = effect;
  if (HELD.has(channel)) {
    const ask = world.asks.find((entry) => entry.id === id);
    if (!ask?.yes) world.broken.push("a request left with no yes");
    else if (ask.sent) world.broken.push("one yes sent two requests");
    else if (ask.request !== JSON.stringify({ channel, args }))
      world.broken.push("the yes was for another request");
    if (ask) ask.sent = true;
  }
  if (channel === "inf:forges:cancel") {
    const running = world.read.flow?.userCode;
    if (running && running === world.others) world.broken.push("a stop for someone else's code");
    world.reached.push("stopped");
  }
  if (channel === "inf:forges:sign-in-key" || effect.typed) {
    const { key } = world;
    const [first] = args as [{ address: string }];
    if (!key || key.ask !== id || effect.typed !== "key")
      world.broken.push("a key's request left without the key it was confirmed for");
    else {
      if (key.host !== first.address) world.broken.push("a key went to another host");
      args = [{ ...first, key: key.text }, ...args.slice(1)];
      world.reached.push("key sent");
    }
    delete world.key;
  }
  world.toHome.push({ id, channel, args });
}

/** The home takes one request and answers it, or its answer is lost on the way. */
function arrive(world: World, { id, channel, args }: Request, lost: boolean): void {
  const { home } = world;
  let value: unknown = { ok: true };
  if (channel === "inf:forges:sign-in") home.flow = value = code(world, args[0] as string);
  if (channel === "inf:forges:sign-in-key") {
    const { address } = args[0] as { address: string };
    signedIn(world, address);
    value = { ok: true, host: address };
  }
  if (channel === "inf:forges:sign-out")
    home.signIns = home.signIns.filter(({ host }) => host !== args[0]);
  if (channel === "inf:forges:cancel") home.flow = null;
  if (channel === "inf:forges:sign-out") world.reached.push("signed out");
  happen(world, { type: "sent", id, ...(lost ? { ok: false, away: true } : { ok: true, value }) });
}

function code(world: World, host: string): ForgeSignInFlow {
  world.codes += 1;
  return {
    host,
    userCode: `CODE-${world.codes}`,
    verificationUri: "https://github.com/login/device",
    expiresAt: 9_000_000_000_000,
  } as ForgeSignInFlow;
}

function signedIn(world: World, host: string): void {
  world.made += 1;
  world.home.signIns = [
    ...world.home.signIns.filter((entry) => entry.host !== host),
    { host, since: world.made },
  ];
  if (host === ONE) world.home.waits = false;
}

/** Runs one move on `world`, or answers false where it cannot happen now. */
function move(world: World, name: Move): boolean {
  const { step, state } = world.out;
  const button = (id: string) => world.out.step?.buttons.some((entry) => entry.id === id) ?? false;
  const press = (id: string) => {
    if (!button(id)) return false;
    happen(world, { type: "press", id });
    return true;
  };
  const asks = ["github", "one", "two", "sign-out", "go", "retry", "key"].includes(name);
  if (asks && world.asks.length >= ASKS) return false;
  switch (name) {
    case "github":
      happen(world, { type: "forge", signIn: GITHUB });
      return true;
    case "one":
      happen(world, { type: "forge", signIn: ONE });
      return true;
    case "two":
      happen(world, { type: "forge", signIn: TWO });
      return true;
    case "manage":
      if (!world.home.signIns.some(({ host }) => host === ONE)) return false;
      happen(world, { type: "forge-manage", key: ONE });
      return true;
    case "sign-out":
      return button("out") ? press("out") && press("out-yes") : press("out-yes");
    case "add-project":
      if (world.added) return false;
      world.added = true;
      world.home.waits = true;
      happen(world, { type: "setup", card: CARD });
      return true;
    case "go":
      return press("go") || press("again");
    case "retry":
    case "cancel":
    case "close":
      if (name !== "close") return press(name);
      if (state.at === "closed") return false;
      happen(world, { type: "closed" });
      return true;
    case "key": {
      if (!step?.field?.held || step.field.sending) return false;
      const typed = { text: `key-${world.typed.length + 1}!`, host: state.forge?.host ?? "none" };
      world.typed.push(typed);
      world.key = { ...typed };
      happen(world, { type: "ready" });
      return true;
    }
    case "yes":
    case "stale-yes":
    case "no": {
      // The newest ask, or one left over from a step the person has since left.
      if (name === "stale-yes" && world.open.length < 2) return false;
      const id = name === "stale-yes" ? world.open.shift() : world.open.pop();
      const ask = world.asks.find((entry) => entry.id === id);
      if (!ask) return false;
      ask.yes = name !== "no";
      if (name === "no" && world.key?.ask === id) delete world.key;
      happen(world, { type: "confirmed", id, answer: name === "no" ? "no" : "yes" });
      return true;
    }
    case "deliver":
    case "lose":
    case "overtake": {
      const [next] = world.toHome.splice(name === "overtake" ? 1 : 0, 1);
      if (!next) return false;
      arrive(world, next, name === "lose");
      return true;
    }
    case "read":
      world.read = view(world);
      happen(world, { type: "look" });
      return true;
    case "reached":
      happen(world, { type: "reached" });
      return true;
    case "approve":
      if (!world.home.flow) return false;
      signedIn(world, world.home.flow.host);
      world.home.flow = null;
      return true;
    case "other-starts":
      if (world.others) return false;
      world.home.flow = code(world, GITHUB);
      world.others = world.home.flow.userCode;
      return true;
  }
}

/** The whole standing with its made-up names numbered in order, so two orders that differ only in them are one. */
function standing(world: World): string {
  const known = new Map<string, string>();
  const { broken: _broken, reached: _reached, names: _names, out, ...rest } = world;
  const asks = rest.asks.filter(
    ({ id }) => world.open.includes(id) || id === out.state.pending?.id,
  );
  return JSON.stringify([out.state, { ...rest, asks, asked: rest.asks.length }]).replace(
    /\bn\d+\b/g,
    (name) => {
      if (!known.has(name)) known.set(name, `N${known.size}`);
      return known.get(name) as string;
    },
  );
}

describe("a phone's sign-ins to where projects live, in every order of events", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks before each request, keeps a key to its own, and stops only its own code", () => {
    const seen = new Set<string>();
    const reached = new Set<string>();
    let orders = 0;
    let front: { world: World; path: Move[] }[] = [{ world: start(), path: [] }];
    while (front.length > 0) {
      const next: typeof front = [];
      for (const { world: from, path } of front)
        for (const name of MOVES) {
          const world = structuredClone(from);
          if (!move(world, name)) continue;
          orders += 1;
          if (world.broken.length > 0)
            expect(world.broken, [...path, name].join(" > ")).toEqual([]);
          for (const what of world.reached) reached.add(what);
          world.reached = [];
          const now = createHash("sha256").update(standing(world)).digest("base64");
          if (seen.has(now)) continue;
          seen.add(now);
          next.push({ world, path: [...path, name] });
        }
      front = next;
    }
    // The orders reach what the rules are about, so a pass is not an empty one.
    expect([...reached].sort()).toEqual(["key sent", "signed out", "stopped"]);
    expect(orders).toBeGreaterThan(10_000);
  }, 325_000);
});
