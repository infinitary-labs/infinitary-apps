import { hereAs } from "@shared/deviceNames";
import {
  DISCORD_APPLICATIONS_PAGE,
  DISCORD_NAME,
  discordBotPage,
  discordInvite,
} from "@shared/discord";
import { FACT_GAP } from "@shared/factGap";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_NAME_MAX,
  INTEGRATIONS_MCP_WORDS,
  type IntegrationsView,
  type IntegrationView,
  MCP_RUNS_MAX,
  MCP_SIGN_IN_PICKS,
  mcpOwnAppReturn,
  type SignInStore,
} from "@shared/integrations";
import { SLACK_MCP_ADDRESS, SLACK_NAME, slackCreateAppPage, slackManifest } from "@shared/slack";
import {
  isXAddress,
  X_CONNECTED_APPS_PAGE,
  X_CONSOLE_PAGE,
  X_MCP_ADDRESS,
  X_NAME,
} from "@shared/x";
import {
  groupState,
  INTEGRATION_EFFECTS,
  INTEGRATION_GROUP_WORDS,
  integrationRowSub,
  ruleWords,
} from "./integrationWords";
import { mcpLeftover, mcpLeftoverWords } from "./mcpLeftover";
import type { PhoneSignInStep } from "./phoneSignIn";

/**
 * Connecting, signing in again to and disconnecting integrations from a
 * phone (docs/integrations.md, "From a phone"): the rows Settings →
 * Integrations draws, `connectionsPage`, and one pure step, `connectionPage`,
 * from what was and what happened to what is, what to draw and what to do.
 * Both phone apps run them, so neither holds a rule or a sentence of its
 * own. Google keeps its own section (`PhoneGoogle`), since its notice and
 * client file are its own.
 *
 * Rules that live here and in what the apps do with the effects:
 *
 * - a request to add, renew or remove a sign-in leaves only as the one
 *   `send` that follows the owner's yes to that one request;
 * - a typed secret never enters this script. A request names the field that
 *   holds it (`{ $typed: <field> }`), and the app puts it in the one `send`
 *   its own submit led to, and nowhere else;
 * - an address a browser ended on goes only to the sign-in whose page this
 *   phone opened, by that page's id;
 * - what an integration may do without asking is shown and never changed.
 */

export type PhoneConnectionFacts = {
  home: string;
  /** The home lists `integrations-from-a-phone`. */
  takes: boolean;
  /** This phone may change things on the home. */
  canChange: boolean;
  /** The home answers now. */
  reached: boolean;
  view: IntegrationsView | null;
  /** Whether the home can keep a sign-in; null until it said. */
  store: SignInStore | null;
};

type Request = { channel: string; args: unknown[] };
type Pending = {
  id: string;
  reason: string;
  request: Request;
  does: "add" | "again" | "token" | "remove";
};

type At =
  | "closed"
  | "app"
  | "setup"
  | "flow"
  | "ended"
  | "connected"
  | "manage"
  | "token"
  | "remove"
  | "removed";

export type PhoneConnectionState = {
  at: At;
  /** What a setup connects: a pick's name, `slack`, `x`, `discord` or `mcp`. */
  what?: string;
  /** The connection this is about, once there is one. */
  id?: string;
  /** What the setup's open fields held, to fill them again after a failure. */
  values?: Record<string, string>;
  /** The X row whose app a new account signs in with. */
  keptFrom?: string;
  /** The MCP server form takes an app of the person's own. */
  ownApp?: boolean;
  pending?: Pending;
  /** The request that waits on the home: a sign-in's attempt, or a token's check. */
  attempt?: string;
  does?: "add" | "again" | "token";
  /** The name the sign-in is for, and the rows that stood as it started. */
  name?: string;
  before?: string[];
  /**
   * A page the home opened, until its connections say which sign-in it is:
   * a push names no attempt, and one this phone stopped, or a window's, may
   * open a page while this one waits.
   */
  offered?: { id: string; url: string; port: number };
  /** The page the sign-in opened here, by its return's id, and whether this phone listens for it. */
  page?: { id: string; caught: boolean | null };
  /** The browser came back, and the home finishes the sign-in. */
  back?: boolean;
  /** The answer never came: the home's connections say how it ended. */
  lost?: boolean;
  /** A removal, check or choice on its way. */
  working?: string;
  /** What the last step said of an entry the service may still list. */
  note?: string;
  problem?: string;
  /** Sign-ins stopped here whose stop the home has not confirmed. */
  cancels: string[];
};

export type PhoneConnectionEvent = {
  /** A name the app makes at random for each event: the sign-in it starts, or the ask it makes. */
  fresh: string;
} & (
  | { type: "add"; what: string }
  | { type: "open"; id: string }
  | { type: "press"; id: string }
  /** The form was sent: its open fields' words, and the secret fields that hold something, by name alone. */
  | { type: "typed"; values: Record<string, string>; filled: string[] }
  | { type: "confirmed"; id: string; answer: "yes" | "no" | "no-lock" }
  /** A `send` came back, or failed; `away` when the home did not answer. */
  | { type: "sent"; id: string; ok: boolean; value?: unknown; error?: string; away?: boolean }
  /** The home's waiting sign-in opened a page. */
  | { type: "page"; id: string; url: string; port: number }
  /** Whether this phone listens for that page's return. */
  | { type: "listening"; id: string; ok: boolean }
  /** An address went to the sign-in whose page this is, or did not. */
  | { type: "returned"; id: string; pasted: boolean; status?: number; away?: boolean }
  /** That page's sign-in waits no more. */
  | { type: "ended"; id: string }
  | { type: "reached" }
  | { type: "look" }
  | { type: "closed" }
);

export type PhoneConnectionEffect =
  | { do: "confirm"; id: string; reason: string }
  | ({ do: "send"; id: string } & Request)
  /** Listen for this page's return on the phone's own loopback address, then show it. */
  | { do: "page"; id: string; url: string; port: number }
  /** Show the waiting page once more. */
  | { do: "show" }
  /** Stop listening and take the page down. */
  | { do: "unlisten" }
  | { do: "refresh" }
  | { do: "close" };

export type PhoneConnectionStep = Omit<
  PhoneSignInStep,
  "field" | "code" | "command" | "choices"
> & {
  choices: { id: string; label: string; note?: string; chosen?: boolean }[];
  /** Numbered steps on another site, each with its page or the value to copy there. */
  how: {
    text: string;
    link?: { label: string; url: string };
    copy?: { label: string; value: string };
  }[];
  form?: {
    fields: {
      id: string;
      label: string;
      hint?: string;
      placeholder?: string;
      value?: string;
      secret: boolean;
      optional?: boolean;
    }[];
    send: string;
    sending: boolean;
    /** The page whose return the one field takes, which goes there and nowhere else. */
    returns?: string;
  };
  /** What the integration may do without asking, as it stands. */
  rules?: {
    title: string;
    note: string;
    groups: {
      id: string;
      label: string;
      rule: string;
      note?: string;
      actions: { label: string; rule: string }[];
    }[];
  };
  /** Small print after the form. */
  notes: string[];
};

export type PhoneConnectionInput = {
  state: PhoneConnectionState | null;
  event: PhoneConnectionEvent;
  facts: PhoneConnectionFacts;
};

export type PhoneConnectionOutput = {
  state: PhoneConnectionState;
  step: PhoneConnectionStep | null;
  /** A sign-in page the home opens now is this one's. */
  waits: boolean;
  effects: PhoneConnectionEffect[];
};

const ADD = "inf:integrations:add";
const AGAIN = "inf:integrations:sign-in-again";
const REMOVE = "inf:integrations:remove";
const DISCORD = "inf:integrations:discord";
const CANCEL = "inf:integrations:sign-in-cancel";
const PAGE = "inf:integrations:sign-in-page";
const CHECK = "inf:integrations:check";
const LIST = "inf:integrations:list";

/** The one field whose words are an address for a waiting page. */
const ADDRESS = "address";

/** Everything a phone can add, in the window's order. */
const ADDS: readonly { what: string; name: string; signsIn: boolean }[] = [
  ...MCP_SIGN_IN_PICKS.map((pick) => ({
    what: pick.name.toLowerCase(),
    name: pick.name,
    signsIn: true,
  })),
  { what: "slack", name: SLACK_NAME, signsIn: true },
  { what: "x", name: X_NAME, signsIn: true },
  { what: "discord", name: DISCORD_NAME, signsIn: true },
  // A server of the person's own may ask for no sign-in, so it needs nowhere to keep one.
  { what: "mcp", name: "", signsIn: false },
];

function typedIn(field: string): { $typed: string } {
  return { $typed: field };
}

/* The rows */

export type PhoneConnectionsPage = {
  title: string;
  rows: { id: string; name: string; line: string; tone: "ok" | "danger" | "idle"; state: string }[];
  /** Why no sign-in can be kept now, and what fixes it. */
  blocked?: string;
  /** The same in a few words, for each row that waits for it, Google's included, which the phones draw themselves. */
  notYet?: string;
  /** Both only say that the home has not answered yet whether it can keep one. */
  checking?: boolean;
  addTitle: string;
  adds: { what: string; label: string; note?: string; off?: boolean }[];
  /** Why this phone changes nothing here. */
  unable?: string;
};

export function connectionsPage({ facts }: { facts: PhoneConnectionFacts }): PhoneConnectionsPage {
  const rows = ours(facts).map((row) => {
    const standing = standingOf(row);
    return {
      id: row.id,
      name: row.name,
      line: [standing.words, integrationRowSub(row, undefined, { where: facts.home })]
        .filter(Boolean)
        .join(FACT_GAP),
      tone: standing.tone,
      state: row.health,
    };
  });
  const page = { title: m.settingsIntegrationsConnectionsTitle(), rows };
  const addTitle = m.settingsPhoneConnectionAdd();
  if (!canStart(facts)) return { ...page, addTitle, adds: [], unable: unable(facts) };
  const unread = facts.store === null;
  const blocked = blockedBy(facts);
  const notYet = blocked && m.settingsPhoneConnectionNotYet({ computer: facts.home });
  // Every way to start a sign-in waits until the home said whether it can keep one.
  const adds = ADDS.map(({ what, name, signsIn }) => ({
    what,
    label: name || m.settingsIntegrationsMcpAdd(),
    ...(unread ? { off: true } : notYet && signsIn ? { off: true, note: notYet } : {}),
  }));
  return {
    ...page,
    ...(blocked ? { blocked, notYet: unread ? blocked : notYet } : {}),
    ...(blocked && unread ? { checking: true } : {}),
    addTitle,
    adds: facts.view && (facts.reached || !unread) ? adds : [],
  };
}

function ours(facts: PhoneConnectionFacts): IntegrationView[] {
  return (facts.view?.integrations ?? []).filter(
    (row) => row.kind === "mcp" || row.kind === "discord",
  );
}

function standingOf(row: IntegrationView): {
  words: string | null;
  tone: "ok" | "danger" | "idle";
} {
  if (row.blocked) return { words: m.integrationsMcpBlocked(), tone: "danger" };
  if (row.held) return { words: m.integrationsMcpHeld(), tone: "danger" };
  if (row.health === "needs_reauth")
    return {
      words: row.firstSignIn ? m.integrationsMcpNeedsFirstSignIn() : m.integrationsMcpNeedsSignIn(),
      tone: "danger",
    };
  if (row.health === "unavailable")
    return { words: m.settingsIntegrationsCouldNotConnect(), tone: "danger" };
  return { words: null, tone: row.paused || row.health !== "ok" ? "idle" : "ok" };
}

/** What keeps the home from keeping a sign-in, and what fixes it, or that it has not said yet; undefined while nothing does. */
function blockedBy(facts: PhoneConnectionFacts): string | undefined {
  const computer = facts.home;
  switch (facts.store) {
    case null:
      return facts.reached ? m.settingsPhoneConnectionStoreChecking({ computer }) : undefined;
    case "ready":
      return undefined;
    case "off":
      return m.settingsPhoneConnectionStoreOff({ computer });
    case "locked":
      return m.settingsPhoneConnectionStoreLocked({ computer });
    case "locked-typed":
      return m.settingsPhoneConnectionStoreLockedTyped({ computer });
    case "no-keyring":
      return m.settingsPhoneConnectionStoreNoKeyring({ computer });
    case "no-keyring-typed":
      return m.settingsPhoneConnectionStoreNoKeyringTyped({ computer });
    case "no-store":
      return m.settingsPhoneConnectionStoreNone({ computer });
    case "unanswered":
      return m.secretsKeyringUnanswered({ computer });
    case "restart":
      return m.settingsSecretsRestartToUseThere({ mac: computer });
    default:
      return m.settingsPhoneConnectionStoreClosed({ computer });
  }
}

function canStart(facts: PhoneConnectionFacts): boolean {
  return facts.takes && facts.canChange;
}

function unable(facts: PhoneConnectionFacts): string {
  return facts.takes
    ? m.settingsPhoneConnectionStays({ computer: facts.home })
    : m.settingsPhoneConnectUpdate({ computer: facts.home });
}

/* One step */

export function connectionPage({
  state,
  event,
  facts,
}: PhoneConnectionInput): PhoneConnectionOutput {
  const from: PhoneConnectionState = state ?? { at: "closed", cancels: [] };
  const effects: PhoneConnectionEffect[] = [];
  const next = ownPage(turn(from, event, facts, effects), facts, effects);
  return { state: next, step: draw(next, facts), waits: waits(next), effects };
}

/** This phone asked for a sign-in in a browser, and the home has not ended it. */
function waits(state: PhoneConnectionState): boolean {
  return state.at === "flow" && state.attempt !== undefined && cancellable(state);
}

function turn(
  state: PhoneConnectionState,
  event: PhoneConnectionEvent,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  switch (event.type) {
    case "add":
      return setUp(stopped(state, effects), event.what, facts, effects);
    case "open": {
      const { cancels } = stopped(state, effects);
      effects.push({ do: "refresh" });
      return { at: "manage", id: event.id, cancels };
    }
    case "press":
      return press(state, event.id, event.fresh, facts, effects);
    case "typed":
      return typed(state, event, facts, effects);
    case "confirmed":
      return confirmed(state, event, facts, effects);
    case "sent":
      return sent(state, event, facts, effects);
    case "page":
      // The home has one sign-in waiting at a time, and opening its page again gives the page a new id.
      if (!waits(state)) return state;
      effects.push({ do: "refresh" });
      return { ...state, offered: { id: event.id, url: event.url, port: event.port } };
    case "listening":
      return state.page?.id === event.id
        ? { ...state, page: { id: event.id, caught: event.ok } }
        : state;
    case "returned": {
      if (state.page?.id !== event.id) return state;
      if (event.pasted) {
        if (event.status === 200) return without(state, "problem");
        return {
          ...state,
          problem:
            event.away || event.status === undefined
              ? m.settingsPhoneConnectNotSent({ computer: facts.home })
              : m.viewReturnPasteRefused(),
        };
      }
      // The return never reached the home: its address is asked for instead.
      return event.away ? { ...state, page: { id: event.id, caught: false } } : state;
    }
    case "ended":
      if (state.offered?.id === event.id) return without(state, "offered");
      if (state.page?.id !== event.id) return state;
      effects.push({ do: "unlisten" });
      return { ...without(state, "page", "problem"), back: true };
    case "reached":
      for (const id of state.cancels) cancel(id, effects);
      if (state.lost && state.attempt) readList(state.attempt, effects);
      if (state.at !== "closed") effects.push({ do: "refresh" });
      return state;
    case "look":
      // The home finished with a sign-in whose answer was lost.
      if (state.lost && state.attempt && facts.view?.signingIn?.attempt !== state.attempt)
        readList(state.attempt, effects);
      return state;
    case "closed":
      return { at: "closed", cancels: stopped(state, effects).cancels };
  }
}

/** Shows the page the home opened once the home's connections name it as this sign-in's. */
function ownPage(
  state: PhoneConnectionState,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  const { offered } = state;
  const waiting = facts.view?.signingIn;
  if (!offered || !waits(state) || waiting?.page !== offered.url) return state;
  if (waiting.attempt !== state.attempt) return without(state, "offered");
  effects.push({ do: "page", ...offered });
  return {
    ...without(state, "offered", "back", "problem"),
    page: { id: offered.id, caught: null },
  };
}

/** Where adding one starts: which app, when an X app is already kept here, or its steps. */
function setUp(
  state: PhoneConnectionState,
  what: string,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  if (!ADDS.some((entry) => entry.what === what)) return state;
  effects.push({ do: "refresh" });
  return {
    at: what === "x" && keptApps(facts).length > 0 ? "app" : "setup",
    what,
    cancels: state.cancels,
  };
}

function keptApps(facts: PhoneConnectionFacts): IntegrationView[] {
  return ours(facts).filter((row) => row.kind === "mcp" && row.runs && isXAddress(row.runs));
}

function press(
  state: PhoneConnectionState,
  id: string,
  fresh: string,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  // One request waits for its owner's yes at a time; a press meanwhile only takes it back.
  if (state.pending && id !== "cancel" && id !== "close") return state;
  const clear = without(state, "problem");
  const row = rowOf(state, facts);
  switch (id) {
    case "close":
    case "done":
      effects.push({ do: "close" });
      return { at: "closed", cancels: stopped(state, effects).cancels };
    case "cancel": {
      if (state.at === "flow" && !cancellable(state)) return state;
      const next = stopped(clear, effects);
      if (next.id) return { at: "manage", id: next.id, cancels: next.cancels };
      if (state.at === "flow") return { ...next, at: "setup" };
      effects.push({ do: "close" });
      return { at: "closed", cancels: next.cancels };
    }
    case "retry":
      if (state.at !== "ended") return state;
      if (state.does === "again") return again(clear, fresh, facts, effects);
      return { ...clear, at: state.does === "token" ? "token" : "setup" };
    case "again":
      return again(clear, fresh, facts, effects);
    case "token":
      return row?.kind === "discord" ? { ...clear, at: "token" } : state;
    case "own-app":
      return state.at === "setup" && state.what === "mcp"
        ? { ...clear, ownApp: !state.ownApp }
        : state;
    case "app:":
      return state.at === "app" ? { ...without(clear, "keptFrom"), at: "setup" } : state;
    case "page": {
      if (state.at !== "flow" || !state.page) return state;
      effects.push({ do: "show" });
      return clear;
    }
    case "check":
      if (!row || state.working) return state;
      send("check", CHECK, [row.id], effects);
      return { ...clear, working: "check" };
    case "remove":
      return row && canStart(facts) ? { ...clear, at: "remove" } : state;
    case "remove-yes":
      if (state.at !== "remove" || !row || state.working || !canStart(facts)) return state;
      return ask(
        { ...clear, name: row.name, note: leftBehind(row) },
        {
          id: fresh,
          reason: m.settingsPhoneConnectReasonRemove({ account: row.name, computer: facts.home }),
          request: { channel: REMOVE, args: [row.id] },
          does: "remove",
        },
        effects,
      );
  }
  if (state.at === "app" && id.startsWith("app:")) {
    const keptFrom = id.slice("app:".length);
    return keptApps(facts).some((entry) => entry.id === keptFrom)
      ? { ...clear, at: "setup", keptFrom }
      : state;
  }
  if (id.startsWith("you:") && row?.discord?.team && !state.working) {
    const member = id.slice("you:".length);
    if (!row.discord.team.members.some((entry) => entry.id === member)) return state;
    send("you", DISCORD, [{ ask: "you", id: row.id, member }], effects);
    return { ...clear, working: "you" };
  }
  return state;
}

/** The setup's words, checked as the window checks them, then its owner's yes. */
function typed(
  state: PhoneConnectionState,
  { values, filled, fresh }: Extract<PhoneConnectionEvent, { type: "typed" }>,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  if (state.pending || !canStart(facts)) return state;
  const held = new Set(filled);
  if (state.at === "token") {
    const row = rowOf(state, facts);
    if (row?.kind !== "discord" || !held.has("token") || blockedBy(facts)) return state;
    return ask(
      without(state, "problem"),
      {
        id: fresh,
        reason: m.settingsPhoneConnectReasonAgain({ account: row.name, computer: facts.home }),
        request: {
          channel: DISCORD,
          args: [{ ask: "token", id: row.id, token: typedIn("token") }],
        },
        does: "token",
      },
      effects,
    );
  }
  const what = ADDS.find((entry) => entry.what === state.what);
  if (state.at !== "setup" || !what || (what.signsIn && blockedBy(facts))) return state;
  const kept = { ...state, values };
  const said = (words: string) => ({ ...kept, problem: words });
  const word = (field: string) => (values[field] ?? "").trim();
  const name = what.what === "discord" ? what.name : word("name");
  if (name.length > INTEGRATION_NAME_MAX)
    return said(m.integrationsMcpNameTooLong({ max: formatNumber(INTEGRATION_NAME_MAX) }));
  const request = addRequest(kept, word, held, fresh);
  if (!name || !request) return kept;
  if (word("runs").length > MCP_RUNS_MAX)
    return said(m.integrationsMcpRunsTooLong({ max: formatNumber(MCP_RUNS_MAX) }));
  return ask(
    { ...without(kept, "problem"), name },
    {
      id: fresh,
      reason: m.settingsPhoneConnectReasonConnect({ provider: name, computer: facts.home }),
      request,
      does: "add",
    },
    effects,
  );
}

/** What adding asks of the home; undefined while a field it needs is empty. */
function addRequest(
  state: PhoneConnectionState,
  word: (field: string) => string,
  held: ReadonlySet<string>,
  attempt: string,
): Request | undefined {
  const add = (runs: string, app?: Record<string, unknown>): Request => ({
    channel: ADD,
    args: [
      { name: word("name"), runs },
      { signIn: true, attempt, ...(app ? { app } : {}) },
    ],
  });
  const ownApp = () => ({
    clientId: word("clientId"),
    ...(held.has("clientSecret") ? { clientSecret: typedIn("clientSecret") } : {}),
  });
  switch (state.what) {
    case "discord":
      return held.has("token")
        ? { channel: DISCORD, args: [{ ask: "add", token: typedIn("token") }] }
        : undefined;
    case "slack":
      return word("clientId") && held.has("clientSecret")
        ? add(SLACK_MCP_ADDRESS, ownApp())
        : undefined;
    case "x":
      if (state.keptFrom) return add(X_MCP_ADDRESS, { keptFrom: state.keptFrom });
      return word("clientId") ? add(X_MCP_ADDRESS, ownApp()) : undefined;
    case "mcp": {
      const runs = word("runs");
      // Only a server at an address signs in, so only it takes the person's own app.
      if (!runs || !state.ownApp || !/^https?:\/\//i.test(runs))
        return runs ? add(runs) : undefined;
      return word("clientId") ? add(runs, ownApp()) : undefined;
    }
    default: {
      const pick = MCP_SIGN_IN_PICKS.find((entry) => entry.name.toLowerCase() === state.what);
      return pick ? add(pick.runs) : undefined;
    }
  }
}

function again(
  state: PhoneConnectionState,
  fresh: string,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  const row = rowOf(state, facts);
  if (row?.kind !== "mcp" || !row.signIn || !canStart(facts) || blockedBy(facts)) return state;
  return ask(
    { ...state, name: row.name },
    {
      id: fresh,
      reason: m.settingsPhoneConnectReasonAgain({ account: row.name, computer: facts.home }),
      request: { channel: AGAIN, args: [row.id, { attempt: fresh }] },
      does: "again",
    },
    effects,
  );
}

/* The owner's yes */

function ask(
  state: PhoneConnectionState,
  pending: Pending,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  effects.push({ do: "confirm", id: pending.id, reason: pending.reason });
  return { ...state, pending };
}

/** The one place a request to add, renew or remove leaves from: its own yes, once. */
function confirmed(
  state: PhoneConnectionState,
  event: Extract<PhoneConnectionEvent, { type: "confirmed" }>,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  const { pending } = state;
  if (!pending || pending.id !== event.id) return state;
  const rest = without(state, "pending", "problem");
  if (event.answer !== "yes")
    return {
      ...rest,
      problem:
        event.answer === "no"
          ? m.settingsPhoneConnectNotConfirmed()
          : m.settingsPhoneConnectionNoLock(),
    };
  effects.push({ do: "send", id: pending.id, ...pending.request });
  if (pending.does === "remove") return { ...rest, working: pending.id };
  return {
    ...without(rest, "offered", "page", "back", "lost", "note"),
    at: "flow",
    attempt: pending.id,
    does: pending.does,
    before: (facts.view?.integrations ?? []).map((row) => row.id),
  };
}

/* The home's answers */

function sent(
  state: PhoneConnectionState,
  event: Extract<PhoneConnectionEvent, { type: "sent" }>,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  const { id, ok } = event;
  if (id.startsWith("cancel:"))
    return ok
      ? { ...state, cancels: state.cancels.filter((entry) => `cancel:${entry}` !== id) }
      : state;
  if (id.startsWith("read:"))
    return ok && state.lost && id === `read:${state.attempt}`
      ? resolved(state, event.value as IntegrationsView, facts, effects)
      : state;
  const said = event.away
    ? m.settingsPhoneConnectNotSent({ computer: facts.home })
    : hereAs(event.error ?? "", facts.home);
  if (id === state.attempt && state.at === "flow") {
    // It may have arrived though its answer did not: the home's connections say, once it answers.
    if (event.away) {
      if (facts.reached) readList(id, effects);
      return { ...state, lost: true };
    }
    effects.push({ do: "unlisten" }, { do: "refresh" });
    if (!ok) return { ...over(state), at: "ended", ...(said ? { problem: said } : {}) };
    // Signing in again answers the connections themselves; an addition, its row beside them.
    const value = event.value as IntegrationsView | { id?: string; view: IntegrationsView };
    return "view" in value
      ? landed(state, value.id ?? state.id, value.view)
      : landed(state, state.id, value);
  }
  if (state.working !== id) return state;
  const rest = without(state, "working");
  if (!ok) return said ? { ...rest, problem: said } : rest;
  effects.push({ do: "refresh" });
  if (id === "check" || id === "you") return rest;
  if (state.note)
    return { at: "removed", name: state.name, note: state.note, cancels: state.cancels };
  effects.push({ do: "close" });
  return { at: "closed", cancels: state.cancels };
}

/** How a sign-in whose answer was lost stands, by the home's own connections. */
function resolved(
  state: PhoneConnectionState,
  view: IntegrationsView,
  facts: PhoneConnectionFacts,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  const { attempt } = state;
  if (!attempt) return state;
  if (view.signingIn?.attempt === attempt) {
    if (!state.page && !state.offered && !state.back) askPage(attempt, effects);
    return state;
  }
  effects.push({ do: "unlisten" }, { do: "refresh" });
  const now = { ...facts, view };
  if (state.does === "add") {
    const added = ours(now).find(
      (row) =>
        !state.before?.includes(row.id) &&
        (state.what === "discord" ? row.kind === "discord" : sameName(row.name, state.name ?? "")),
    );
    if (added) return landed(state, added.id, view);
  } else if (rowOf(state, now)?.health === "ok") {
    // It works, whether by this sign-in or the one before: its own row says so, and no more.
    return { at: "manage", id: state.id, cancels: state.cancels };
  }
  // Whatever still runs there ends, so a new start never meets this one finishing.
  const cancels = state.does === "token" || state.what === "discord" ? [] : [attempt];
  for (const entry of cancels) cancel(entry, effects);
  return {
    ...over(state),
    at: "ended",
    problem: m.settingsPhoneConnectStopped({ computer: facts.home }),
    cancels: [...state.cancels, ...cancels],
  };
}

function landed(
  state: PhoneConnectionState,
  id: string | undefined,
  view: IntegrationsView,
): PhoneConnectionState {
  const row = view.integrations.find((entry) => entry.id === id);
  const leftover = state.does === "again" && row ? mcpLeftover(row, "signed-in-again") : null;
  return {
    at: "connected",
    id,
    does: state.does,
    what: state.what,
    name: row?.name ?? state.name,
    ...(leftover ? { note: mcpLeftoverWords(leftover) } : {}),
    cancels: state.cancels,
  };
}

/** What the service keeps after a removal here, which only the person can clear there. */
function leftBehind(row: IntegrationView): string | undefined {
  if (row.kind === "discord") return m.integrationsDiscordRemoved();
  if (row.runs && isXAddress(row.runs) && row.signIn) return m.integrationsXRemoved();
  const leftover = mcpLeftover(row, "removed");
  return leftover ? mcpLeftoverWords(leftover) : undefined;
}

function over(state: PhoneConnectionState): PhoneConnectionState {
  return without(state, "attempt", "offered", "page", "back", "lost", "before");
}

/** A bot token's check has no stop at the home; every sign-in in a browser does. */
function cancellable(state: PhoneConnectionState): boolean {
  return state.does !== "token" && state.what !== "discord";
}

/** Leaves whatever runs: its sign-in is told to stop, again on each return until the home says it heard. */
function stopped(
  state: PhoneConnectionState,
  effects: PhoneConnectionEffect[],
): PhoneConnectionState {
  const { attempt } = state;
  const rest = without(over(state), "pending", "problem");
  if (!attempt || state.at !== "flow") return rest;
  effects.push({ do: "unlisten" });
  if (!cancellable(state)) return rest;
  cancel(attempt, effects);
  return { ...rest, cancels: [...state.cancels, attempt] };
}

/* Requests that need no yes */

function send(
  id: string,
  channel: string,
  args: unknown[],
  effects: PhoneConnectionEffect[],
): void {
  effects.push({ do: "send", id, channel, args });
}

function cancel(attempt: string, effects: PhoneConnectionEffect[]): void {
  send(`cancel:${attempt}`, CANCEL, [{ attempt }], effects);
}

function readList(attempt: string, effects: PhoneConnectionEffect[]): void {
  send(`read:${attempt}`, LIST, [], effects);
}

function askPage(attempt: string, effects: PhoneConnectionEffect[]): void {
  send(`page:${attempt}`, PAGE, [{ attempt }], effects);
}

/* What the facts say */

function rowOf(
  state: PhoneConnectionState,
  facts: PhoneConnectionFacts,
): IntegrationView | undefined {
  return state.id ? ours(facts).find((row) => row.id === state.id) : undefined;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The first name no connection has: the service's own, then "Notion 2" and on. */
function freeName(base: string, facts: PhoneConnectionFacts): string {
  const taken = facts.view?.integrations ?? [];
  let name = base;
  for (let at = 2; taken.some((row) => sameName(row.name, name)); at += 1) name = `${base} ${at}`;
  return name;
}

/* What to draw */

type Button = PhoneConnectionStep["buttons"][number];

const plain = (id: string, label: string, busy = false): Button => ({
  id,
  label,
  tone: "plain",
  ...(busy ? { busy } : {}),
});
const primary = (id: string, label: string, busy = false): Button => ({
  ...plain(id, label, busy),
  tone: "primary",
});
const danger = (id: string, label: string, busy = false): Button => ({
  ...plain(id, label, busy),
  tone: "danger",
});
const cancelButton = () => plain("cancel", m.accountsConnectCancel());
const closeButton = () => plain("close", m.settingsAddProjectClose());

function base(state: PhoneConnectionState, id: string, title: string): PhoneConnectionStep {
  return {
    id: [id, state.what, state.keptFrom, state.id].filter(Boolean).join(":"),
    title,
    lines: [],
    how: [],
    choices: [],
    notes: [],
    links: [],
    buttons: [],
  };
}

function draw(
  state: PhoneConnectionState,
  facts: PhoneConnectionFacts,
): PhoneConnectionStep | null {
  if (state.at === "closed") return null;
  const step = body(state, facts);
  return state.problem ? { ...step, problem: state.problem } : step;
}

function body(state: PhoneConnectionState, facts: PhoneConnectionFacts): PhoneConnectionStep {
  const computer = facts.home;
  if (!canStart(facts) && state.at !== "manage")
    return {
      ...base(state, "off", m.settingsIntegrationsConnectionsTitle()),
      lines: [unable(facts)],
      buttons: [closeButton()],
    };
  const busy = state.pending !== undefined;
  const row = rowOf(state, facts);
  const name = state.name ?? row?.name ?? "";
  switch (state.at) {
    case "app":
      return {
        ...base(state, "app", m.integrationsXSetupTitle()),
        lines: [m.integrationsXSetupWhichApp()],
        choices: [
          ...keptApps(facts).map((entry) => ({
            id: `app:${entry.id}`,
            label: m.integrationsXSetupReuse({ name: entry.name }),
          })),
          { id: "app:", label: m.integrationsXSetupAnotherApp() },
        ],
        buttons: [cancelButton()],
      };
    case "setup":
      return setupStep(state, facts, busy);
    case "flow":
      return flowStep(state, facts, name);
    case "ended":
      return {
        ...base(
          state,
          "ended",
          state.does === "add"
            ? m.integrationsMcpAdd({ name })
            : m.settingsPhoneConnectReasonAgain({ account: name, computer }),
        ),
        buttons: [primary("retry", m.settingsForgeTryAgain(), busy), closeButton()],
      };
    case "connected":
      return {
        ...base(state, "connected", m.settingsPhoneConnectConnected({ provider: name, computer })),
        lines: [m.settingsPhoneConnectStay({ computer }), ...(state.note ? [state.note] : [])],
        ...(row?.discord ? discordParts(row) : {}),
        buttons: [
          ...(row?.discord
            ? [plain("check", m.settingsIntegrationsCheckNow(), state.working === "check")]
            : []),
          primary("done", m.settingsDevicesDone()),
        ],
      };
    case "removed":
      return {
        ...base(state, "removed", name),
        lines: state.note ? [state.note] : [],
        links:
          state.note === m.integrationsXRemoved()
            ? [{ label: m.integrationsXOpenConnectedApps(), url: X_CONNECTED_APPS_PAGE }]
            : [],
        buttons: [primary("done", m.settingsDevicesDone())],
      };
    default:
      return rowStep(state, facts, row, busy);
  }
}

function setupStep(
  state: PhoneConnectionState,
  facts: PhoneConnectionFacts,
  busy: boolean,
): PhoneConnectionStep {
  const computer = facts.home;
  const values = state.values ?? {};
  const open = (id: string, label: string, more: Partial<Field> = {}): Field => ({
    id,
    label,
    secret: false,
    ...(values[id] !== undefined ? { value: values[id] } : {}),
    ...more,
  });
  const secret = (id: string, label: string, more: Partial<Field> = {}): Field => ({
    id,
    label,
    secret: true,
    ...more,
  });
  const named = (of: string): Field =>
    open("name", m.integrationsSlackSetupName(), {
      value: values.name ?? (of ? freeName(of, facts) : ""),
    });
  const form = (fields: Field[]) => ({
    fields,
    send: m.integrationsSlackSetupConnect(),
    sending: busy,
  });
  const keeps = { foot: m.settingsPhoneConnectKeeps({ computer }), buttons: [cancelButton()] };
  const blocked = state.what === "mcp" ? undefined : blockedBy(facts);
  if (blocked)
    return {
      ...base(state, "blocked", m.integrationsMcpAdd({ name: nameOf(state.what) })),
      lines: [blocked],
      buttons: [closeButton()],
    };
  const back = { label: m.integrationsMcpOwnAppReturn(), value: mcpOwnAppReturn() };
  switch (state.what) {
    case "slack":
      return {
        ...base(state, "setup", m.integrationsSlackSetupTitle()),
        lines: [m.integrationsSlackSetupLead()],
        how: [
          {
            text: m.integrationsSlackSetupStepPage(),
            link: { label: m.integrationsSlackSetupOpenPage(), url: slackCreateAppPage() },
            copy: {
              label: m.settingsPhoneConnectionSlackManifest(),
              value: JSON.stringify(slackManifest(), null, 2),
            },
          },
          { text: m.integrationsSlackSetupStepAdmin() },
          { text: m.integrationsSlackSetupStepCopy() },
          { text: m.integrationsSlackSetupStepConnect() },
        ],
        form: form([
          open("clientId", m.integrationsSlackSetupClientId()),
          secret("clientSecret", m.integrationsSlackSetupClientSecret()),
          named(SLACK_NAME),
        ]),
        notes: [hereAs(m.integrationsSlackSetupStays(), computer)],
        ...keeps,
      };
    case "x":
      return {
        ...base(state, "setup", m.integrationsXSetupTitle()),
        lines: [m.integrationsXSetupLead()],
        how: [
          ...(state.keptFrom
            ? []
            : [
                {
                  text: m.integrationsXSetupStepPage(),
                  link: { label: m.integrationsXSetupOpenPage(), url: X_CONSOLE_PAGE },
                },
                { text: m.integrationsXSetupStepApp(), copy: back },
                { text: m.integrationsXSetupStepCredits() },
                { text: m.integrationsXSetupStepCopy() },
              ]),
          { text: m.integrationsXSetupStepConnect() },
        ],
        form: form([
          ...(state.keptFrom
            ? []
            : [
                open("clientId", m.integrationsXSetupClientId()),
                secret("clientSecret", m.integrationsXSetupClientSecret(), {
                  optional: true,
                  hint: hereAs(m.integrationsXSetupSecretHint(), computer),
                }),
              ]),
          named(X_NAME),
        ]),
        notes: [
          m.integrationsXSetupStays(),
          m.integrationsXSetupRules(),
          m.integrationsXSetupTraining(),
        ],
        ...keeps,
      };
    case "discord":
      return {
        ...base(state, "setup", m.integrationsDiscordSetupTitle()),
        lines: [m.integrationsDiscordSetupLead()],
        how: [
          {
            text: m.integrationsDiscordSetupStepPortal(),
            link: { label: m.integrationsDiscordOpenPortal(), url: DISCORD_APPLICATIONS_PAGE },
          },
          { text: m.integrationsDiscordSetupStepBot() },
          { text: m.integrationsDiscordSetupStepToken() },
          { text: m.integrationsDiscordSetupStepConnect() },
        ],
        form: form([secret("token", m.integrationsDiscordTokenField())]),
        notes: [
          m.integrationsDiscordSetupStays(),
          m.integrationsDiscordBeforeName(),
          m.integrationsDiscordBeforeChannels(),
          m.integrationsDiscordBeforeReview(),
          m.integrationsDiscordSetupTraining(),
        ],
        ...keeps,
      };
    case "mcp":
      return {
        ...base(state, "setup", m.settingsIntegrationsMcpAdd()),
        how: state.ownApp ? [{ text: m.integrationsMcpOwnAppHint(), copy: back }] : [],
        form: form([
          named(""),
          open("runs", INTEGRATIONS_MCP_WORDS.runs, {
            placeholder: INTEGRATIONS_MCP_WORDS.runsPlaceholder,
            hint: hereAs(m.integrationsMcpRunsHint(), computer),
          }),
          ...(state.ownApp
            ? [
                open("clientId", m.integrationsMcpOwnAppId()),
                secret("clientSecret", m.integrationsMcpOwnAppSecret(), { optional: true }),
              ]
            : []),
        ]),
        // A server that asks for a sign-in is refused at its end, so this says so first.
        lines: [blockedBy(facts)].filter((line) => line !== undefined),
        foot: keeps.foot,
        buttons: [
          ...(state.ownApp ? [] : [plain("own-app", m.integrationsMcpOwnApp(), busy)]),
          cancelButton(),
        ],
      };
    default: {
      const name = nameOf(state.what);
      return {
        ...base(state, "setup", m.integrationsMcpAdd({ name })),
        lines: [m.integrationsMcpOfferBody({ name })],
        form: form([named(name)]),
        ...keeps,
      };
    }
  }
}

type Field = NonNullable<PhoneConnectionStep["form"]>["fields"][number];

function nameOf(what: string | undefined): string {
  return ADDS.find((entry) => entry.what === what)?.name || m.settingsIntegrationsMcpAdd();
}

function flowStep(
  state: PhoneConnectionState,
  facts: PhoneConnectionFacts,
  name: string,
): PhoneConnectionStep {
  const computer = facts.home;
  const step: PhoneConnectionStep = {
    ...base(
      state,
      "flow",
      state.does === "add"
        ? m.integrationsMcpAdd({ name })
        : m.settingsPhoneConnectReasonAgain({ account: name, computer }),
    ),
    foot: m.settingsPhoneConnectKeeps({ computer }),
    buttons: cancellable(state) ? [cancelButton()] : [],
  };
  if (!facts.reached) return { ...step, lines: [m.settingsPhoneConnectOutOfReach({ computer })] };
  const { page } = state;
  if (!page)
    return {
      ...step,
      waiting: m.settingsDevicesSignInsSigningIn({ who: computer, provider: name }),
    };
  const waiting = facts.view?.signingIn;
  const mine = waiting?.attempt === state.attempt ? waiting : undefined;
  const host = hostOf(mine?.page);
  return {
    ...step,
    id: `${step.id}:${page.id}`,
    lines: [
      ...(host ? [m.integrationsSignInPageAt({ host })] : []),
      ...(mine?.tokenHost ? [m.integrationsMcpOwnAppTokenAt({ host: mine.tokenHost })] : []),
      ...(page.caught === false ? [m.viewReturnPasteLead({ name })] : []),
    ],
    ...(page.caught === false
      ? {
          form: {
            fields: [
              {
                id: ADDRESS,
                label: m.viewReturnPasteLabel({ name }),
                placeholder: m.viewReturnPastePlaceholder(),
                secret: false,
              },
            ],
            send: m.viewReturnPasteSend({ mac: computer }),
            sending: false,
            returns: page.id,
          },
        }
      : {}),
    waiting: m.integrationsSignInWaiting({ name }),
    buttons: [plain("page", m.integrationsSignInAgain()), ...step.buttons],
  };
}

/** A Discord bot's servers, what it lacks and which team member is the person. */
function discordParts(row: IntegrationView): Partial<PhoneConnectionStep> {
  const { discord } = row;
  if (!discord) return {};
  return {
    how: [
      ...(discord.messageContent
        ? []
        : [
            {
              text: m.integrationsDiscordMessageContentOff(),
              link: {
                label: m.integrationsDiscordOpenBotPage(),
                url: discordBotPage(discord.application),
              },
            },
          ]),
      {
        text: m.integrationsDiscordSetupStepInvite(),
        link: {
          label:
            discord.servers.length === 0
              ? m.integrationsDiscordAddToServer()
              : m.integrationsDiscordAddToAnother(),
          url: discordInvite(discord.application),
        },
      },
      {
        text:
          discord.servers.length === 0
            ? `${m.integrationsDiscordNoServers()} ${m.integrationsDiscordSetupStepCheck()}`
            : m.integrationsDiscordServers({
                servers: discord.servers.map((server) => server.name).join(", "),
              }),
      },
    ],
  };
}

function rowStep(
  state: PhoneConnectionState,
  facts: PhoneConnectionFacts,
  row: IntegrationView | undefined,
  busy: boolean,
): PhoneConnectionStep {
  const computer = facts.home;
  const name = row?.name ?? state.name ?? "";
  if (!row && !state.working)
    return {
      ...base(state, "gone", m.settingsIntegrationsConnectionsTitle()),
      lines: [m.settingsPhoneConnectionGone({ computer })],
      buttons: [closeButton()],
    };
  if (state.at === "remove")
    return {
      ...base(state, "remove", m.settingsPhoneConnectReasonRemove({ account: name, computer })),
      lines: [m.settingsPhoneConnectionRemoveAsk({ computer, name })],
      buttons: [
        danger(
          "remove-yes",
          m.settingsSubscriptionsMenuDisconnect(),
          busy || state.working !== undefined,
        ),
        cancelButton(),
      ],
    };
  if (!row) return base(state, "manage", name);
  const blocked = blockedBy(facts);
  if (state.at === "token")
    return {
      ...base(state, "token", m.settingsPhoneConnectReasonAgain({ account: row.name, computer })),
      lines: [m.integrationsDiscordSignedOut(), ...(blocked ? [blocked] : [])],
      ...(blocked
        ? {}
        : {
            form: {
              fields: [{ id: "token", label: m.integrationsDiscordNewToken(), secret: true }],
              send: m.integrationsDiscordKeepToken(),
              sending: busy,
            },
          }),
      links: row.discord
        ? [
            {
              label: m.integrationsDiscordOpenBotPage(),
              url: discordBotPage(row.discord.application),
            },
          ]
        : [],
      notes: [m.integrationsDiscordSetupStays()],
      buttons: [cancelButton()],
    };
  const standing = standingOf(row);
  const lapsed = row.health === "needs_reauth";
  const signs = row.kind === "mcp" && row.signIn === true;
  const signIn = row.firstSignIn
    ? m.settingsIntegrationsSignIn()
    : m.settingsIntegrationsSignInAgain();
  const may = canStart(facts);
  const discord = row.discord && !lapsed ? discordParts(row) : {};
  return {
    ...base(state, "manage", row.name),
    lines: [
      ...(standing.words ? [standing.words] : []),
      integrationRowSub(row, undefined, { where: computer }),
      ...(row.blocked ? [m.integrationsMcpBlockedDetail()] : []),
      ...(row.held ? [hereAs(m.integrationsMcpHeldDetail(), computer)] : []),
      ...(row.outOfCredits ? [m.integrationsXOutOfCredits()] : []),
      ...(may && blocked && (signs || (lapsed && row.discord)) ? [blocked] : []),
      ...(may ? [] : [unable(facts)]),
      ...(may && row.discord?.team
        ? [m.integrationsDiscordTeamWho(), m.integrationsDiscordTeamWhy()]
        : []),
    ],
    ...discord,
    choices: may
      ? (row.discord?.team?.members ?? []).map((member) => ({
          id: `you:${member.id}`,
          label: member.name,
          ...(row.discord?.team?.you === member.id ? { chosen: true } : {}),
        }))
      : [],
    ...rulesOf(row),
    buttons: may
      ? [
          ...(signs && !blocked ? [(lapsed ? primary : plain)("again", signIn, busy)] : []),
          ...(lapsed && row.discord && !blocked
            ? [primary("token", m.integrationsDiscordNewToken())]
            : []),
          plain("check", m.settingsIntegrationsCheckNow(), state.working === "check"),
          danger("remove", m.settingsSubscriptionsMenuDisconnect()),
        ]
      : [closeButton()],
    foot: m.settingsPhoneConnectStay({ computer }),
  };
}

function rulesOf(row: IntegrationView): Pick<PhoneConnectionStep, "rules"> {
  const words = (actions: IntegrationView["actions"]): string => {
    const on = actions.filter((action) => action.enabled);
    if (on.length === 0) return ruleWords("never");
    // A group of destructive actions alone has no rule but theirs.
    const own = on.every((action) => action.destructive)
      ? on.map(({ destructive: _own, ...action }) => action)
      : on;
    const state = groupState(own);
    return state.rule === "mixed"
      ? m.settingsIntegrationsGroupMixed({
          allowed: formatNumber(state.allowed),
          count: formatNumber(state.count),
        })
      : ruleWords(state.rule, row.asker);
  };
  const groups = INTEGRATION_EFFECTS.map((effect) => ({
    effect,
    actions: row.actions.filter((action) => action.effect === effect),
  })).filter((group) => group.actions.length > 0);
  if (groups.length === 0) return {};
  return {
    rules: {
      title: m.settingsPhoneConnectionRules(),
      note: m.settingsPhoneConnectionRulesNote(),
      groups: groups.map(({ effect, actions }) => {
        const own = actions.filter((action) => action.destructive).length;
        return {
          id: effect,
          label: INTEGRATION_GROUP_WORDS[effect](),
          rule: words(actions),
          ...(own > 0 && own < actions.length
            ? { note: m.settingsIntegrationsGroupDestructive({ count: own }) }
            : {}),
          actions: actions.map((action) => ({
            label: action.label,
            rule: action.enabled ? ruleWords(action.rule, row.asker) : ruleWords("never"),
          })),
        };
      }),
    },
  };
}

function hostOf(page: string | undefined): string | undefined {
  try {
    return page ? new URL(page).host : undefined;
  } catch {
    return undefined;
  }
}

function without<K extends keyof PhoneConnectionState>(
  state: PhoneConnectionState,
  ...keys: K[]
): PhoneConnectionState {
  const next = { ...state };
  for (const key of keys) delete next[key];
  return next;
}
