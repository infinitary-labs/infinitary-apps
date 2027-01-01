import { createHash } from "node:crypto";
import { integrationHandlers } from "@core/dispatcher/integrationHandlers";
import { BrowserSignInWait } from "@core/integrations/browserSignInWait";
import { SignInReturns } from "@core/signInReturns";
import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { describe, expect, it } from "vitest";
import {
  connectionPage,
  type PhoneConnectionEvent,
  type PhoneConnectionFacts,
  type PhoneConnectionOutput,
} from "../src/renderer/src/settings/phoneIntegrations";
import { freeSpentMemory } from "./helpers/spentMemory";

/**
 * Bounded check of the rules a phone's integration sign-ins keep
 * (docs/integrations.md, "From a phone"):
 *
 * 1. A phone sends a request to add, renew or remove a sign-in only after its
 *    owner confirmed that one request, and once.
 * 2. What is typed on a phone reaches only the sign-in that asked for it, and
 *    a cancelled sign-in takes nothing.
 * 3. An address a browser ended on goes only to the sign-in this phone waits
 *    for, whose page it opened.
 * 4. A phone never changes what an integration may do without asking.
 *
 * It runs every order of the events below, of any length, in which the owner
 * is asked at most `asks` times and the connection comes back at most `returns`
 * times (each asks the home once more for what was missed), on the code that
 * ships: the phones' own step (`connectionPage`), the home's handlers, its
 * wait on a browser (`BrowserSignInWait`) and the way a return takes to it
 * (`SignInReturns`).
 * The connection, the lock's answer, the service's own pages and where keys
 * are kept stand in. So does what each app does with a typed key, which this
 * file writes as the apps do. Orders that reach one same standing are
 * followed once.
 */

function row(more: Partial<IntegrationView> & Pick<IntegrationView, "id" | "kind" | "name">) {
  return {
    account: null,
    health: "needs_reauth",
    paused: false,
    actions: [],
    ...more,
  } as IntegrationView;
}
const LINEAR = row({
  id: "linear",
  kind: "mcp",
  name: "Linear",
  runs: "https://mcp.linear.app/mcp",
  signIn: true,
});
const DISCORD = row({ id: "discord", kind: "discord", name: "Discord" });

/** The requests that add, renew or remove a sign-in. */
const HELD = new Set([
  "inf:integrations:add",
  "inf:integrations:sign-in-again",
  "inf:integrations:remove",
  "inf:integrations:discord",
]);
/** Everything else a phone may ask here. */
const FREE = new Set([
  "inf:integrations:list",
  "inf:integrations:sign-in-cancel",
  "inf:integrations:sign-in-page",
]);

const MOVES = [
  "add",
  "again",
  "token",
  "remove",
  "cancel",
  "close",
  "yes",
  "stale-yes",
  "no",
  "deliver",
  "lose",
  "overtake",
  "hear",
  "look",
  "approve",
  "approve-old",
  "window",
  "reached",
] as const;
type Move = (typeof MOVES)[number];

/** Each run's moves, and how often its owner is asked and the connection comes back in one order. */
type Run = { moves: readonly Move[]; typing?: true; asks: number; returns: number };
const without = (...left: Move[]) => MOVES.filter((move) => !left.includes(move));
/** One browser sign-in beside a window's own, through two lost connections. */
const ONE: Run = { moves: without("token", "remove"), asks: 1, returns: 2 };
/** Two browser sign-ins, so one's answer could reach the other. */
const TWO: Run = { moves: without("token", "remove", "window", "reached"), asks: 2, returns: 0 };
/** Two typed keys, or one beside a removal. */
const TYPED: Run = {
  moves: without("again", "window", "approve-old"),
  typing: true,
  asks: 2,
  returns: 1,
};

type Request = { id: string; channel: string; args: unknown[] };
type Push = { type: "page"; id: string; url: string; port: number } | { type: "ended"; id: string };

/** The sign-in an address is for, as the state its service sent back names it. */
const addressOf = (attempt: string) => `http://127.0.0.1:1/callback?code=c&state=${attempt}`;

class World {
  private out: PhoneConnectionOutput = {
    state: { at: "closed", cancels: [] },
    step: null,
    waits: false,
    effects: [],
  };
  private names = 0;
  private readonly toHome: Request[] = [];
  private readonly toPhone: Push[] = [];
  private readonly asks = new Map<string, { request: string; yes: number; sent: number }>();
  private open: string[] = [];
  /** What the app holds of a typed key, by the event that gave it, until its request leaves. */
  private readonly typed = new Map<string, string>();
  /** The sign-in each typed key was typed for. */
  private readonly typedFor = new Map<string, string>();
  /** Pages this phone's browser opened, newest last, with the sign-in each belongs to. */
  private readonly pages: { id: string; url: string }[] = [];
  private readonly returns: SignInReturns;
  private readonly wait = new BrowserSignInWait(() => {});
  /** The home's sign-ins that wait for a return, by port. */
  private readonly ports = new Map<number, { attempt: string; take: () => void }>();
  /** Stopped on the phone or at the home, whichever came first. */
  private readonly cancelled = new Set<string>();
  private readonly handlers: ReturnType<typeof integrationHandlers>;
  private rows = [LINEAR, DISCORD];
  private view: IntegrationsView;
  private opened = 0;
  private windows = 0;
  private returned = 0;
  readonly reached = { sent: 0, kept: 0, refused: 0, tokens: 0 };
  readonly broken: string[] = [];

  constructor(private readonly run: Run) {
    this.returns = new SignInReturns((async (input: string) => {
      const url = new URL(input);
      const at = this.ports.get(Number(url.port));
      if (!at) throw new Error("nothing listens");
      // As each sign-in does: a return that names another one is not its.
      if (url.searchParams.get("state") !== at.attempt) return new Response("", { status: 400 });
      at.take();
      return new Response("done", { status: 200 });
    }) as never);
    const integrations = {
      view: () => this.homeView(),
      changed: () => this.homeView(),
      add: async (
        kind: string,
        input: { name?: string; token?: string },
        signIn: boolean,
        attempt?: string,
      ) => {
        if (kind === "discord") {
          this.took(input.token, "add");
          return { id: "discord-2", view: this.homeView() };
        }
        if (signIn) await this.browser(input.name ?? "", attempt ?? "");
        return { id: "notion", view: this.homeView() };
      },
      signInAgain: async (_id: string, attempt?: string) => {
        await this.browser("Linear", attempt ?? "");
        return this.homeView();
      },
      openSignInPage: (attempt?: string) => this.wait.openPage(attempt),
      cancelSignIn: (attempt?: string) => {
        if (attempt) this.cancelled.add(attempt);
        this.wait.cancel(attempt);
      },
      remove: async (id: string) => {
        this.rows = this.rows.filter((entry) => entry.id !== id);
        return this.homeView();
      },
    };
    this.handlers = integrationHandlers(
      {
        integrations,
        integrationDiscord: {
          replaceToken: async (_id: string, token: string) => this.took(token, "token"),
        },
      } as never,
      this.returns,
      () => {},
    );
    this.view = this.homeView();
  }

  private homeView(): IntegrationsView {
    return { integrations: this.rows, addable: [], ...this.wait.view() } as never;
  }

  private took(token: string | undefined, by: "add" | "token"): void {
    this.reached.tokens += 1;
    if (!token || this.typedFor.get(token) !== by)
      this.broken.push("a sign-in took a key typed for another");
  }

  /** The home's side of one browser sign-in, which keeps its sign-in once its own return comes back. */
  private async browser(name: string, attempt: string): Promise<void> {
    const waiting = this.wait.start(name, attempt);
    const over = new AbortController();
    waiting.handle.signal.addEventListener("abort", () => over.abort(), { once: true });
    this.opened += 1;
    const port = this.opened;
    const url = `https://sign-in.example/?state=${attempt}`;
    try {
      const back = new Promise<void>((resolve, reject) => {
        this.ports.set(port, { attempt, take: resolve });
        over.signal.addEventListener("abort", () => reject(new Error("ended")), { once: true });
      });
      back.catch(() => {});
      const show = async () => {
        const id = `page-${attempt}-${this.names}`;
        const given = this.returns.open({ port, ended: over.signal });
        this.ids.set(id, given);
        over.signal.addEventListener("abort", () => this.toPhone.push({ type: "ended", id }), {
          once: true,
        });
        this.toPhone.push({ type: "page", id, url, port });
      };
      await show();
      waiting.handle.opened({ page: url, again: show });
      await back;
      if (this.cancelled.has(attempt)) this.broken.push("a cancelled sign-in was kept");
      this.reached.kept += 1;
    } catch {
      throw new Error(waiting.ended() ?? "ended");
    } finally {
      this.ports.delete(port);
      waiting.done();
      over.abort();
    }
  }

  /** The home's made-up return ids, by names that stay the same from run to run. */
  private readonly ids = new Map<string, string>();

  private happen(event: Omit<PhoneConnectionEvent, "fresh"> & Record<string, unknown>): string {
    this.names += 1;
    const fresh = `n${this.names}`;
    const facts: PhoneConnectionFacts = {
      home: "harbor",
      takes: true,
      canChange: true,
      reached: true,
      store: "ready",
      view: this.view,
    };
    this.out = connectionPage({
      state: this.out.state,
      event: { fresh, ...event } as PhoneConnectionEvent,
      facts,
    });
    for (const effect of this.out.effects) {
      if (effect.do === "confirm") {
        const { pending } = this.out.state;
        this.asks.set(effect.id, {
          request: JSON.stringify(pending?.id === effect.id ? pending.request : null),
          yes: 0,
          sent: 0,
        });
        this.open.push(effect.id);
      }
      if (effect.do === "page") {
        if (!effect.url.endsWith(`state=${this.out.state.attempt}`))
          this.broken.push("a page of another sign-in was shown as this one's");
        this.pages.push({ id: effect.id, url: effect.url });
      }
      if (effect.do !== "send") continue;
      if (HELD.has(effect.channel)) {
        const ask = this.asks.get(effect.id);
        const request = JSON.stringify({ channel: effect.channel, args: effect.args });
        if (!ask || ask.yes === 0) this.broken.push("a request left with no yes");
        else if (ask.sent > 0) this.broken.push("one yes sent two requests");
        else if (ask.request !== request) this.broken.push("the yes was for another request");
        if (ask) ask.sent += 1;
        this.reached.sent += 1;
      } else if (!FREE.has(effect.channel)) this.broken.push(`a phone asked ${effect.channel}`);
      if (this.toHome.some((entry) => entry.id === effect.id)) continue;
      this.toHome.push({
        id: effect.id,
        channel: effect.channel,
        args: this.filled(effect.id, effect.args),
      });
    }
    for (const value of this.typedFor.keys())
      if (JSON.stringify(this.out).includes(value))
        this.broken.push("the script held what was typed");
    return fresh;
  }

  /** As each app: a typed key goes into the one request its own submit led to, and is let go. */
  private filled(id: string, args: unknown[]): unknown[] {
    const text = JSON.stringify(args);
    const value = this.typed.get(id);
    this.typed.delete(id);
    if (!text.includes("$typed")) return args;
    if (value === undefined) this.broken.push("a request asked for a key nobody typed for it");
    return JSON.parse(text.replace('{"$typed":"token"}', JSON.stringify(value ?? "")));
  }

  /** Fills the field on screen and sends it. */
  private submit(by: "add" | "token"): void {
    const value = `typed-${this.typedFor.size + 1}`;
    this.typedFor.set(value, by);
    // The app keys what was typed by the event it sends.
    this.typed.set(`n${this.names + 1}`, value);
    this.happen({ type: "typed", values: {}, filled: ["token"] });
  }

  async move(move: Move): Promise<boolean> {
    const { step, state } = this.out;
    const button = (id: string) => step?.buttons.some((entry) => entry.id === id);
    if (["add", "again", "token", "remove"].includes(move) && this.asks.size >= this.run.asks)
      return false;
    switch (move) {
      case "add":
        this.happen({ type: "add", what: this.run.typing ? "discord" : "notion" });
        if (this.run.typing) this.submit("add");
        else this.happen({ type: "typed", values: { name: "Notion" }, filled: [] });
        break;
      case "again":
        this.happen({ type: "open", id: "linear" });
        this.happen({ type: "press", id: "again" });
        break;
      case "token":
        this.happen({ type: "open", id: "discord" });
        this.happen({ type: "press", id: "token" });
        this.submit("token");
        break;
      case "remove":
        this.happen({ type: "open", id: "linear" });
        this.happen({ type: "press", id: "remove" });
        this.happen({ type: "press", id: "remove-yes" });
        break;
      case "cancel":
        if (!button("cancel")) return false;
        if (state.attempt) this.cancelled.add(state.attempt);
        this.happen({ type: "press", id: "cancel" });
        break;
      case "close":
        if (state.at === "closed") return false;
        if (state.attempt) this.cancelled.add(state.attempt);
        this.happen({ type: "closed" });
        break;
      case "yes":
      case "stale-yes":
      case "no": {
        const at = move === "stale-yes" ? 0 : this.open.length - 1;
        const id = this.open[at];
        if (!id || (move === "stale-yes" && this.open.length < 2)) return false;
        this.open = this.open.filter((entry) => entry !== id);
        const ask = this.asks.get(id);
        if (ask && move !== "no") ask.yes += 1;
        this.happen({ type: "confirmed", id, answer: move === "no" ? "no" : "yes" });
        break;
      }
      case "deliver":
      case "lose":
      case "overtake": {
        // The home answers requests side by side, so a later one can be taken first.
        const [next] = this.toHome.splice(move === "overtake" ? 1 : 0, 1);
        if (!next) return false;
        void this.arrive(next, move === "lose");
        break;
      }
      case "hear": {
        const push = this.toPhone.shift();
        if (!push) return false;
        this.happen(push);
        if (push.type === "page") this.happen({ type: "listening", id: push.id, ok: true });
        break;
      }
      case "look": {
        const now = this.homeView();
        if (JSON.stringify(now) === JSON.stringify(this.view)) return false;
        this.view = now;
        this.happen({ type: "look" });
        break;
      }
      case "approve":
      case "approve-old": {
        // The person approves on a page their browser opened, and its return comes back here.
        const page = this.pages.at(move === "approve" ? -1 : -2);
        if (!page) return false;
        await this.back(page, state.page?.id);
        break;
      }
      case "window":
        // A computer's own window starts a sign-in meanwhile, whose page reaches every view.
        if (this.windows > 0) return false;
        this.windows += 1;
        void this.browser("Slack", "a-window").catch(() => {});
        break;
      case "reached":
        if (this.returned >= this.run.returns) return false;
        if (state.at !== "flow" && state.cancels.length === 0) return false;
        this.returned += 1;
        this.happen({ type: "reached" });
        break;
    }
    await new Promise((resolve) => setImmediate(resolve));
    return true;
  }

  /** What the browser on this phone brought back goes to the page this phone waits on, and no other. */
  private async back(page: { id: string; url: string }, waiting: string | undefined) {
    if (!waiting) return;
    const attempt = new URL(page.url).searchParams.get("state") as string;
    const kept = this.reached.kept;
    // Read before the return: a sign-in it ends is waited for no more.
    const mine = this.out.state.attempt;
    const given = this.ids.get(waiting) as string;
    try {
      const { status } = await this.handlers["inf:integrations:sign-in-return"]({
        id: given,
        address: addressOf(attempt),
      });
      if (status !== 200) this.reached.refused += 1;
      else if (attempt !== mine) this.broken.push("a return was taken by another sign-in");
      this.happen({ type: "returned", id: waiting, pasted: false, status });
    } catch {
      this.reached.refused += 1;
      if (this.reached.kept !== kept) this.broken.push("a refused return was kept");
      this.happen({ type: "returned", id: waiting, pasted: false, status: 502 });
    }
  }

  private async arrive({ id, channel, args }: Request, lost: boolean): Promise<void> {
    let answer: { ok: boolean; value?: unknown; error?: string };
    try {
      const ask = this.handlers[channel as keyof typeof this.handlers] as (
        ...given: unknown[]
      ) => unknown;
      const running = Promise.resolve(ask(...args));
      if (lost) {
        running.catch(() => {});
        this.happen({ type: "sent", id, ok: false, away: true });
        return;
      }
      answer = { ok: true, value: await running };
    } catch (caught) {
      answer = { ok: false, error: String(caught) };
    }
    if (!lost) this.happen({ type: "sent", id, ...answer });
  }

  /** Lets go of every sign-in still waiting, and its timer. */
  async end(): Promise<void> {
    this.wait.cancel();
    await new Promise((resolve) => setImmediate(resolve));
  }

  /** The whole standing with its made-up names numbered in order, so two orders that differ only in them are one. */
  standing(): string {
    const whole = JSON.stringify([
      this.out.state,
      this.toHome,
      this.toPhone,
      this.open,
      this.open.map((id) => this.asks.get(id)),
      this.asks.size,
      [...this.typed],
      this.pages.slice(-2),
      [...this.cancelled],
      [...this.ports].map(([, at]) => at.attempt),
      this.homeView(),
      this.view,
      this.windows,
      this.returned,
    ]);
    const known = new Map<string, string>();
    return whole.replace(/\bn\d+\b|\bpage-[\w-]+/g, (name) => {
      if (!known.has(name)) known.set(name, `N${known.size}`);
      return known.get(name) as string;
    });
  }
}

/** Follows every order of a run's moves until none reaches anything new. */
async function everyOrder(run: Run) {
  const seen = new Set<string>();
  let front: Move[][] = [[]];
  const total = { orders: 0, sent: 0, kept: 0, refused: 0, tokens: 0 };
  while (front.length > 0) {
    const next: Move[][] = [];
    for (let at = 0; at < front.length; at += 25) {
      const paths = front
        .slice(at, at + 25)
        .flatMap((path) => run.moves.map((move) => [...path, move]));
      const ran = await Promise.all(
        paths.map(async (path) => {
          const world = new World(run);
          let went = true;
          for (const move of path) went = await world.move(move);
          const standing = went ? world.standing() : "";
          // What ends it is no move of this order.
          const broken = [...world.broken];
          await world.end();
          return { path, went, standing, broken, reached: world.reached };
        }),
      );
      for (const { path, went, standing, broken, reached } of ran) {
        if (!went) continue;
        total.orders += 1;
        expect(broken, path.join(" > ")).toEqual([]);
        for (const key of ["sent", "kept", "refused", "tokens"] as const)
          total[key] += reached[key];
        const mark = createHash("sha256").update(standing).digest("base64");
        if (seen.has(mark)) continue;
        seen.add(mark);
        next.push(path);
      }
      await freeSpentMemory();
    }
    front = next;
  }
  return total;
}

describe("a phone's integration sign-ins, in every order of events", () => {
  // The orders reach what the rules are about, so a pass is not an empty one.
  it.each([
    ["one sign-in in a browser beside a window's", ONE],
    ["two sign-ins in a browser", TWO],
  ])(
    "keeps the rules with %s",
    async (_, run) => {
      const total = await everyOrder(run);
      expect(total.sent).toBeGreaterThan(0);
      expect(total.kept).toBeGreaterThan(0);
      expect(total.refused).toBeGreaterThan(0);
    },
    600_000,
  );

  it("keeps the rules with a typed key beside another, and a removal", async () => {
    const total = await everyOrder(TYPED);
    expect(total.sent).toBeGreaterThan(0);
    expect(total.tokens).toBeGreaterThan(0);
  }, 300_000);
});
