import { hereAs } from "@shared/deviceNames";
import { forgePlace, hostOfAddress, kindByName } from "@shared/forge";
import { hostOfSignInKey } from "@shared/forgeAccounts";
import {
  CHANGE_REQUEST_HOSTS,
  hostOfServerIntegration,
  isServerIntegration,
  keyFormStartHost,
  type SignInKind,
  signInKind,
} from "@shared/forgeKinds";
import {
  FORGE_BROWSER_WORDS,
  type ForgeKeySignInResult,
  type ForgeSignInFlow,
  type ForgesView,
  type ForgeWaitingProject,
  forgeAddressExample,
  forgeApplicationsPage,
  forgeBrowserRedirect,
  forgeBrowserSignInSchema,
  forgeKeyPage,
  forgeKeyPlace,
  forgeKeyProblemText,
  forgeKeyScopesText,
  forgeStartProblemText,
  SERVER_VIEWS,
} from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { integrationHostArrival, integrationSignIn } from "@shared/integrations";
import {
  type ComputerForges,
  type DeviceSignInFlow,
  signInPlace,
  wordedPlace,
} from "@shared/signIns";
import { ask, type Pending } from "./phoneOwnerYes";
import type {
  PhoneSignInEffect,
  PhoneSignInFacts,
  PhoneSignInState,
  PhoneSignInStep,
} from "./phoneSignIn";

/**
 * Signing in to and out of where projects live from a phone (docs/ios.md,
 * "Code hosts from the phone"): the code-host half of the one step both apps
 * run (`phoneSignIn.ts`). GitHub signs in with a code, GitHub Enterprise and
 * Bitbucket with a key, and GitLab with either.
 *
 * A key never enters this script: the app holds what was typed, says only
 * that it is `ready`, and puts it in the one request its owner said yes to.
 *
 * The home runs one code at a time and says how it stands in `inf:forges`,
 * which names no asker, so a code here is known by its own letters.
 */
export type PhoneForge = {
  at:
    | "needed"
    | "choose"
    | "address"
    | "ready"
    | "how"
    | "key"
    | "browser"
    | "code"
    | "ended"
    | "connected"
    | "manage"
    | "out";
  kind?: SignInKind;
  host?: string;
  /** The sign-in made again, managed or signed out of, by its key. */
  key?: string;
  /** The address last typed, to correct. */
  address?: string;
  applicationId?: string;
  /** A card asked for this, so leaving it closes the sheet. */
  card?: true;
  /** The setup card whose project waits for this sign-in, and the project. */
  setup?: string;
  project?: string;
  /** The newest refusal of that card's projects when this sign-in was asked for; a later one answers it. */
  refused?: number;
  /** When each sign-in of the host was made before this one was asked for. */
  before?: Record<string, number>;
  /** How its code starts: GitHub's own, or a registered application's. */
  starts?: "code" | "browser";
  /** The name of the running code on a computer that runs work. */
  signInId?: string;
  code?: { userCode: string; link: string };
  /** The home answered this phone's own request with the code, so this phone may stop it. */
  own?: true;
  /** The computer has said this code runs, so its silence after is an end. */
  heard?: true;
  /** A computer that runs work named this code no more; its sign-ins are read once again first. */
  silent?: true;
  /** The start left and no answer came: the next reading says whether it arrived. */
  unsure?: true;
  end?: "expired" | "failed" | "stopped";
};

export type PhoneForgeEvent =
  /** Sign in to where projects live: a card's `signIn`, or none to choose. */
  | { type: "forge"; signIn?: string; deviceId?: string }
  | { type: "forge-manage"; key: string; deviceId?: string }
  /** A card's Add was pressed here: its project may come to wait for a sign-in. */
  | { type: "setup"; card: string }
  /** The app holds a typed key for the field on screen; the key itself stays there. */
  | { type: "ready" };

/** How long after Add a project that comes to wait opens its step here. */
const WATCH_MS = 60_000;
const GITHUB_HOST = CHANGE_REQUEST_HOSTS.github.publicHost;
/** The stop of a code of the home's, by its letters; a computer that runs work stops one by its name. */
const STOP = "code:";

type Effects = PhoneSignInEffect[];
type Places = ForgesView | ComputerForges;
type Held = Places["signIns"][number];

/* What happened */

export function forgeTurn(
  state: PhoneSignInState,
  event: PhoneForgeEvent & { fresh: string },
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  switch (event.type) {
    case "setup":
      return state.at === "closed"
        ? { ...state, watch: { card: event.card, until: Date.now() + WATCH_MS } }
        : state;
    case "forge": {
      effects.push({ do: "refresh" });
      const next = opened(state, { at: "choose" }, event.deviceId);
      return event.signIn ? arrive(next, event.signIn, event.fresh, facts, effects) : next;
    }
    case "forge-manage":
      effects.push({ do: "refresh" });
      return opened(state, { at: "manage", key: event.key }, event.deviceId);
    case "ready":
      return keyReady(state, event.fresh, facts, effects);
  }
}

function opened(
  state: PhoneSignInState,
  forge: PhoneForge,
  deviceId: string | undefined,
): PhoneSignInState {
  return { ...stillOwed(state), at: "forge", forge, ...(deviceId ? { deviceId } : {}) };
}

/** A card's sign-in, as Settings → Integrations reads its `signIn`. */
function arrive(
  state: PhoneSignInState,
  signIn: string,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const target = integrationSignIn(signIn);
  if (isServerIntegration(target)) {
    const kind = hostOfServerIntegration(target)?.kind;
    return kind ? at(state, { at: "address", kind, card: true }) : state;
  }
  const arrival = integrationHostArrival(target);
  // A wait for one account names it after a #, and another account there does not end it.
  const [named = target, account] = (arrival?.host ?? target).split("#");
  const host = hostOfSignInKey(named);
  const held = placesOf(state, facts)?.signIns.find((entry) =>
    account ? entry.host === host && entry.user === account : keyOf(entry) === named,
  );
  const key = held && keyOf(held);
  if (held?.state === "ok" || held?.way === "cli")
    return at(state, { at: "manage", ...(key ? { key } : {}), card: true });
  const kind = arrival?.kind ?? kindOf(state, host, facts);
  return begin(
    at(state, { at: "choose", card: true, ...(key ? { key } : {}) }),
    host,
    kind,
    fresh,
    facts,
    effects,
  );
}

/** The first step of a sign-in to one host, which its kind decides. */
function begin(
  state: PhoneSignInState,
  host: string,
  kind: SignInKind | undefined,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  if (!kind) return at(state, { ...kept(state), at: "choose" });
  const forge: PhoneForge = { ...kept(state), at: "key", kind, host };
  if (host === GITHUB_HOST)
    return startCode(at(state, { ...forge, at: "ready" }), fresh, facts, effects);
  return at(state, kind === "gitlab" ? { ...forge, at: "how" } : forge);
}

export function forgePress(
  state: PhoneSignInState,
  id: string,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const { forge } = state;
  if (!forge || !facts.canChange) return state;
  const clear = plain(state);
  const { kind, host } = forge;
  const held = heldOf(state, facts);
  switch (id) {
    case "cancel": {
      const next = forgeStopped(clear, facts, effects);
      if (forge.setup) return at(next, { ...kept(next), at: "needed", ...(host ? { host } : {}) });
      if (forge.key) return at(next, { ...kept(next), at: "manage" });
      if (!forge.card) return at(next, { at: "choose" });
      effects.push({ do: "close" });
      return { ...stillOwed(next), at: "closed" };
    }
    case "another":
      return at(forgeStopped(clear, facts, effects), { at: "choose" });
    case "host:github":
      return begin(clear, GITHUB_HOST, "github", fresh, facts, effects);
    case "use-key":
      return forge.at === "how" || forge.at === "browser"
        ? at(clear, { ...kept(state), at: "key", kind, host })
        : state;
    case "use-code":
      return forge.at === "how" ? at(clear, { ...forge, at: "browser" }) : state;
    case "retry":
      return forge.starts ? startCode(clear, fresh, facts, effects) : state;
    case "go": {
      if (forge.at === "ready") return startCode(clear, fresh, facts, effects);
      const waits = waitingOf(state, facts);
      return forge.at === "needed" && waits
        ? begin(clear, waits.host, kindOf(state, waits.host, facts), fresh, facts, effects)
        : state;
    }
    case "again": {
      // An organization's block names no sign-in: the host's own first one is made again.
      const on = forge.at === "needed" ? waitingOf(state, facts)?.host : held?.host;
      if (!on || held?.way === "cli") return state;
      const applicationId = placesOf(state, facts)?.signIns.find(
        (entry) => entry.host === on,
      )?.applicationId;
      const next = at(clear, { ...kept(state), ...(held ? { key: keyOf(held) } : {}), at: "key" });
      const begun = begin(next, on, kindOf(state, on, facts), fresh, facts, effects);
      return applicationId && begun.forge?.at === "how"
        ? at(begun, { ...begun.forge, at: "browser", applicationId })
        : begun;
    }
    case "open-key":
      if (forge.at === "key" && kind && host)
        effects.push({ do: "open", url: forgeKeyPage(kind, host) });
      return clear;
    case "open-applications":
      if (forge.at === "browser" && host)
        effects.push({ do: "open", url: forgeApplicationsPage(host) });
      return clear;
    case "copy-command":
      if (forge.at === "browser" && host)
        effects.push({ do: "copy", text: forgeBrowserRedirect(host) });
      return clear;
    case "open-organization": {
      const page = waitingOf(state, facts)?.block?.page;
      if (forge.at === "needed" && page) effects.push({ do: "open", url: page });
      return clear;
    }
    case "copy-open":
      if (forge.at === "code" && forge.code)
        effects.push(
          { do: "copy", text: forge.code.userCode },
          { do: "open", url: forge.code.link },
        );
      return clear;
    case "out":
      return held ? at(clear, { ...kept(state), at: "out" }) : state;
    case "out-yes":
      if (forge.at !== "out" || !held || state.working) return state;
      return ask(
        clear,
        {
          id: fresh,
          reason: m.settingsPhoneForgeReasonOut({
            host: placeName(held.host, facts, state),
            computer: computerOf(state, facts),
          }),
          request: { channel: "inf:forges:sign-out", args: [keyOf(held), ...on(state)] },
          does: "remove",
        },
        effects,
      );
  }
  const server = id.startsWith("server:") ? signInKind(id.slice("server:".length)) : undefined;
  return server && forge.at === "choose"
    ? at(clear, { ...kept(state), at: "address", kind: server })
    : state;
}

/** An address or a public Application ID; a key comes as `ready`, never here. */
export function forgeTyped(
  state: PhoneSignInState,
  value: string,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const { forge } = state;
  if (!forge || !facts.canChange) return state;
  const clear = plain(state);
  if (forge.at === "address" && forge.kind) {
    const host = hostOfAddress(value);
    return host
      ? begin(clear, host, forge.kind, fresh, facts, effects)
      : {
          ...at(state, { ...forge, address: value }),
          problem: forgeKeyProblemText("address", null, SERVER_VIEWS[forge.kind]),
        };
  }
  if (forge.at === "browser" && forge.host) {
    const applicationId = value.trim();
    const known = forgeBrowserSignInSchema.shape.applicationId.safeParse(applicationId).success;
    const next = at(clear, { ...forge, applicationId });
    return known
      ? startCode(next, fresh, facts, effects)
      : { ...next, problem: forgeStartProblemText("not-found", forge.host) };
  }
  return state;
}

/* What asks the owner */

function startCode(
  state: PhoneSignInState,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const { forge } = state;
  if (!forge?.host || !facts.canChange) return state;
  const { kind = "github", host, applicationId } = forge;
  const browser = host !== GITHUB_HOST;
  if (browser && !applicationId) return state;
  return ask(
    at(state, {
      ...forge,
      end: undefined,
      before: madeAt(state, host, facts),
      refused: refusedAt(state, facts),
      starts: browser ? "browser" : "code",
    }),
    {
      id: fresh,
      reason: reasonIn(state, facts),
      request: browser
        ? {
            channel: "inf:forges:sign-in-browser",
            args: [{ kind, address: host, applicationId }, ...on(state)],
          }
        : { channel: "inf:forges:sign-in", args: [forge.key ?? host, ...on(state)] },
      does: "start",
    },
    effects,
  );
}

function keyReady(
  state: PhoneSignInState,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const { forge } = state;
  if (forge?.at !== "key" || !forge.kind || !forge.host || !facts.canChange) return state;
  if (state.pending || state.working) return state;
  return ask(
    at(plain(state), {
      ...forge,
      before: madeAt(state, forge.host, facts),
      refused: refusedAt(state, facts),
    }),
    {
      id: fresh,
      reason: reasonIn(state, facts),
      request: {
        channel: "inf:forges:sign-in-key",
        args: [{ kind: forge.kind, address: forge.host }, ...on(state)],
      },
      does: "start",
      typed: "key",
    },
    effects,
  );
}

function reasonIn(state: PhoneSignInState, facts: PhoneSignInFacts): string {
  return m.settingsPhoneForgeReasonIn({
    host: placeName(state.forge?.host ?? "", facts, state),
    computer: computerOf(state, facts),
  });
}

/** The request its owner said yes to has just left. */
export function forgeWent(state: PhoneSignInState, pending: Pending): PhoneSignInState {
  const { forge } = state;
  if (!forge) return state;
  const next = { ...plain(state), working: pending.id };
  if (pending.does === "remove" || pending.typed) return next;
  const {
    code: _code,
    own: _own,
    signInId: _id,
    heard: _heard,
    silent: _silent,
    end: _end,
    ...rest
  } = forge;
  return at(next, { ...rest, at: "code" });
}

/* The home's answers */

/** True for a request of a code host's, which `forgeSent` takes. */
export function forgeAsked(state: PhoneSignInState, id: string): boolean {
  return state.at === "forge" && state.working === id;
}

export function forgeSent(
  state: PhoneSignInState,
  sent: { ok: boolean; value?: unknown; error?: string; away?: boolean },
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const { forge } = state;
  if (!forge) return state;
  const { working: _working, ...rest } = state;
  effects.push({ do: "refresh" });
  const lost = m.settingsPhoneConnectNotSent({ computer: facts.home });
  if (forge.at === "out") {
    if (!sent.ok) return { ...rest, problem: sent.away ? lost : m.settingsForgeSignOutFailed() };
    effects.push({ do: "close" });
    return { ...stillOwed(state), at: "closed" };
  }
  if (forge.at === "key") {
    if (!sent.ok) {
      // The key may have arrived though its answer did not: a new sign-in there says so.
      return sent.away
        ? { ...at(rest, { ...forge, unsure: true }), problem: lost }
        : {
            ...rest,
            problem:
              words(sent.error, state, facts) ??
              m.settingsForgeKeyUnreachable({ host: forge.host ?? "" }),
          };
    }
    const answer = sent.value as ForgeKeySignInResult;
    return answer.ok
      ? at(rest, { ...forge, at: "connected", host: answer.host })
      : {
          ...rest,
          problem: forgeKeyProblemText(
            answer.problem,
            answer.host ?? forge.host ?? null,
            SERVER_VIEWS[forge.kind ?? "github"],
          ),
        };
  }
  if (forge.at !== "code") return rest;
  if (sent.away) return at(rest, { ...forge, unsure: true });
  if (!sent.ok) {
    const problem = forge.starts === "browser" ? undefined : words(sent.error, state, facts);
    return { ...failed(rest, forge), ...(problem ? { problem } : {}) };
  }
  const value = sent.value as ForgeSignInFlow | { signInId: string };
  return "userCode" in value
    ? at(rest, {
        ...forge,
        host: value.host,
        code: { userCode: value.userCode, link: value.verificationUri },
        own: true,
      })
    : at(rest, { ...forge, signInId: value.signInId });
}

/** Moves on by itself where a reading settled the step. */
export function forgeSettled(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  event: string,
  effects: Effects,
): PhoneSignInState {
  const next = settledOnce(state, facts, event, effects);
  // One reading can hold the new sign-in and what still stops its project, and no later one need come.
  return next !== state && next.forge?.at === "connected"
    ? settledOnce(next, facts, event, effects)
    : next;
}

function settledOnce(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  event: string,
  effects: Effects,
): PhoneSignInState {
  const { forge, watch } = state;
  if (state.at === "closed" && watch) {
    if (Date.now() > watch.until) return { ...stillOwed(state), at: "closed" };
    const waits = refusedSince(facts, watch);
    return waits
      ? opened(state, { at: "needed", setup: waits.card, project: waits.project }, undefined)
      : state;
  }
  if (state.at !== "forge" || !forge) return state;
  if (forge.at === "connected") {
    // The host took the sign-in, and the card still has a project that waits: for its organization, or another host.
    const waits =
      forge.setup &&
      refusedSince(facts, { card: forge.setup, host: forge.host, after: forge.refused });
    return waits
      ? at(plain(state), {
          at: "needed",
          setup: waits.card,
          project: waits.project,
          host: waits.host,
        })
      : state;
  }
  // Signed in to elsewhere meanwhile, the project waits no more.
  if (forge.at === "needed" && !waitingOf(state, facts) && facts.forges)
    return { ...stillOwed(state), at: "closed" };
  if (forge.at === "ended" || (forge.at === "key" && forge.unsure && !state.pending))
    return arrived(state, facts) ?? state;
  if (forge.at !== "code" || state.working) return state;
  const made = arrived(state, facts);
  if (made) return made;
  return state.deviceId
    ? settledThere(state, forge, facts, event, effects)
    : settledHere(state, forge, facts, event);
}

/** A start that failed. One with a typed Application ID goes back to its field, to correct it or use a key. */
function failed(state: PhoneSignInState, forge: PhoneForge): PhoneSignInState {
  const typed = forge.starts === "browser" && !forge.code;
  return at(state, { ...forge, at: typed ? "browser" : "ended", end: "failed" });
}

/** What the sheet, closed on a finished sign-in, still watches: its card's project may yet be refused. */
export function forgeFollowed({
  at: on,
  forge,
}: PhoneSignInState): Pick<PhoneSignInState, "watch"> {
  return on === "forge" && forge?.at === "connected" && forge.setup
    ? {
        watch: {
          card: forge.setup,
          until: Date.now() + WATCH_MS,
          ...(forge.host ? { host: forge.host } : {}),
          ...(forge.refused ? { after: forge.refused } : {}),
        },
      }
    : {};
}

/** A new sign-in to the host since this one was asked for. */
function arrived(state: PhoneSignInState, facts: PhoneSignInFacts): PhoneSignInState | undefined {
  const { forge } = state;
  if (!forge?.before) return undefined;
  const { before } = forge;
  const made = placesOf(state, facts)?.signIns.find(
    (entry) =>
      entry.host === forge.host &&
      entry.state !== "needs_reauth" &&
      before[keyOf(entry)] !== entry.since,
  );
  return made && at(plain(state), { ...forge, at: "connected", key: keyOf(made) });
}

function settledHere(
  state: PhoneSignInState,
  forge: PhoneForge,
  facts: PhoneSignInFacts,
  event: string,
): PhoneSignInState {
  const flow = facts.forges?.flow;
  const mine = flow?.host === forge.host && (!forge.code || flow?.userCode === forge.code.userCode);
  if (flow && mine) {
    const { unsure: _unsure, ...rest } = forge;
    return at(state, {
      ...rest,
      heard: true,
      code: { userCode: flow.userCode, link: flow.verificationUri },
    });
  }
  const over = forge.heard || (forge.unsure && event === "look" && facts.reached);
  if (!over) return state;
  const ended = facts.forges?.ended;
  return at(state, {
    ...forge,
    at: "ended",
    end: forge.heard && ended?.host === forge.host ? (ended?.end ?? "stopped") : "stopped",
  });
}

function settledThere(
  state: PhoneSignInState,
  forge: PhoneForge,
  facts: PhoneSignInFacts,
  event: string,
  effects: Effects,
): PhoneSignInState {
  const flow = flowThere(state, facts);
  if (flow) {
    const notice = flow.notice;
    const link = notice?.url ?? flow.link;
    const code =
      notice?.userCode && link ? { code: { userCode: notice.userCode, link } } : undefined;
    const next = at(state, { ...forge, heard: true, ...code });
    if (flow.phase !== "ended") return next;
    const error = words(flow.ended.error, state, facts);
    return {
      ...failed(next, next.forge ?? forge),
      ...(error ? { problem: error } : {}),
    };
  }
  if (forge.heard && !forge.silent) {
    effects.push({ do: "refresh" });
    return at(state, { ...forge, silent: true });
  }
  const over = (forge.silent || forge.unsure) && event === "look" && facts.reached;
  return over ? at(state, { ...forge, at: "ended", end: "stopped" }) : state;
}

/**
 * Leaves whatever runs: a code of this phone's is told to stop, and nothing
 * else is. One whose start is still unanswered has no name yet, so the
 * answer that names it stops it (`forgeLeft`).
 */
export function forgeStopped(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  const { forge, working, pending: _pending, ...rest } = state;
  if (!forge) return state;
  const next = { ...rest, forge };
  if (forge.at === "code" && working) return { ...next, left: [...(state.left ?? []), working] };
  if (forge.at !== "code" && forge.at !== "ended") return next;
  if (state.deviceId) {
    if (!forge.signInId) return next;
    effects.push(stop(forge.signInId));
    return { ...next, cancels: [...state.cancels, forge.signInId] };
  }
  // The home's stop names no code: one that took this one's place there goes on, as does one read there
  // after this phone's own request lost its answer, which may be anyone's.
  const running = facts.forges?.flow;
  if (forge.at === "ended" || !forge.code || !forge.own) return next;
  if (running && running.userCode !== forge.code.userCode) return next;
  effects.push(stop(`${STOP}${forge.code.userCode}`));
  return next;
}

/** The answer to a start this phone has since left: the code it names is stopped. Null for any other answer. */
export function forgeLeft(
  state: PhoneSignInState,
  sent: { id: string; ok: boolean; value?: unknown },
  effects: Effects,
): PhoneSignInState | null {
  if (!state.left?.includes(sent.id)) return null;
  const { left, ...rest } = state;
  const others = left.filter((id) => id !== sent.id);
  const next = others.length > 0 ? { ...rest, left: others } : rest;
  if (!sent.ok) return next;
  const value = sent.value as ForgeSignInFlow | { signInId: string };
  const id = "userCode" in value ? `${STOP}${value.userCode}` : value.signInId;
  // The home is read first, since its stop names no code (`restops`).
  effects.push(isHomeStop(id) ? { do: "refresh" } : stop(id));
  return { ...next, cancels: [...state.cancels, id] };
}

function stop(id: string): PhoneSignInEffect {
  return id.startsWith(STOP)
    ? { do: "send", id: `cancel:${id}`, channel: "inf:forges:cancel", args: [] }
    : { do: "send", id: `cancel:${id}`, channel: "inf:auth:cancel", args: [id] };
}

/** Whether a stop is of a code of the home's, which `restops` sends only while that code runs. */
export function isHomeStop(id: string): boolean {
  return id.startsWith(STOP);
}

/**
 * The stops of the home's codes still owed, once it is read: a code that runs
 * under the same letters is stopped, and any other is over. Each leaves once
 * and is owed again only when it was lost, since the home's stop names no
 * code and one too many would end someone else's.
 */
export function restops(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  effects: Effects,
): PhoneSignInState {
  if (!facts.reached || !facts.forges || !state.cancels.some(isHomeStop)) return state;
  const running = facts.forges.flow ? `${STOP}${facts.forges.flow.userCode}` : undefined;
  if (running && state.cancels.includes(running)) effects.push(stop(running));
  return { ...state, cancels: state.cancels.filter((id) => !isHomeStop(id)) };
}

/* What the facts say */

function at(state: PhoneSignInState, forge: PhoneForge): PhoneSignInState {
  return { ...state, at: "forge", forge };
}

/** What outlives a step: the stops still owed. */
export function stillOwed({
  cancels,
  left,
}: PhoneSignInState): Pick<PhoneSignInState, "cancels" | "left"> {
  return { cancels, ...(left ? { left } : {}) };
}

function plain(state: PhoneSignInState): PhoneSignInState {
  const { problem: _problem, ...rest } = state;
  return rest;
}

/** What a step keeps of the one before: what asked for it. */
function kept({ forge }: PhoneSignInState): Pick<PhoneForge, "card" | "setup" | "project" | "key"> {
  return {
    ...(forge?.card ? { card: forge.card } : {}),
    ...(forge?.setup ? { setup: forge.setup } : {}),
    ...(forge?.project ? { project: forge.project } : {}),
    ...(forge?.key ? { key: forge.key } : {}),
  };
}

function on(state: PhoneSignInState): string[] {
  return state.deviceId ? [state.deviceId] : [];
}

function deviceOf(state: PhoneSignInState, facts: PhoneSignInFacts) {
  return facts.devices.find((device) => device.deviceId === state.deviceId);
}

function placesOf(state: PhoneSignInState, facts: PhoneSignInFacts): Places | undefined {
  return state.deviceId ? deviceOf(state, facts)?.signIns?.forges : (facts.forges ?? undefined);
}

function computerOf(state: PhoneSignInState, facts: PhoneSignInFacts): string {
  const device = deviceOf(state, facts);
  return device ? wordedPlace(signInPlace(device)).who : facts.home;
}

function flowThere(state: PhoneSignInState, facts: PhoneSignInFacts): DeviceSignInFlow | undefined {
  return deviceOf(state, facts)?.flows?.find((flow) => flow.signInId === state.forge?.signInId);
}

function keyOf(entry: { host: string; key?: string | undefined }): string {
  return entry.key ?? entry.host;
}

function heldOf(state: PhoneSignInState, facts: PhoneSignInFacts): Held | undefined {
  const key = state.forge?.key;
  return key === undefined
    ? undefined
    : placesOf(state, facts)?.signIns.find((entry) => keyOf(entry) === key);
}

function madeAt(
  state: PhoneSignInState,
  host: string,
  facts: PhoneSignInFacts,
): Record<string, number> {
  return Object.fromEntries(
    (placesOf(state, facts)?.signIns ?? [])
      .filter((entry) => entry.host === host)
      .map((entry) => [keyOf(entry), entry.since]),
  );
}

function waitingOf(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
): ForgeWaitingProject | undefined {
  const all = waitingFor(facts, state.forge?.setup);
  return all.find((entry) => entry.host === state.forge?.host) ?? all[0];
}

function waitingFor(facts: PhoneSignInFacts, card: string | undefined): ForgeWaitingProject[] {
  return facts.forges?.waiting?.filter((entry) => entry.card === card) ?? [];
}

function refusedAt(state: PhoneSignInState, facts: PhoneSignInFacts): number {
  return Math.max(0, ...waitingFor(facts, state.forge?.setup).map((entry) => entry.since));
}

/** A card's project that waits on another host than `host`, or was refused there `after` then. */
function refusedSince(
  facts: PhoneSignInFacts,
  {
    card,
    host,
    after = 0,
  }: { card: string; host?: string | undefined; after?: number | undefined },
): ForgeWaitingProject | undefined {
  return waitingFor(facts, card).find((entry) => entry.host !== host || entry.since > after);
}

function kindOf(
  state: PhoneSignInState,
  host: string,
  facts: PhoneSignInFacts,
): SignInKind | undefined {
  const places = placesOf(state, facts);
  const known = [...(places?.signIns ?? []), ...(places?.hosts ?? [])].find(
    (entry) => entry.host === host,
  );
  return signInKind(known?.server?.kind ?? kindByName(host));
}

/** The person's word for a host: GitHub, or its address on their own server. */
function placeName(host: string, facts: PhoneSignInFacts, state: PhoneSignInState): string {
  const kind = kindOf(state, host, facts) ?? "git";
  return forgePlace({ kind, host }) ?? host;
}

function words(
  text: string | undefined,
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
): string | undefined {
  return text ? hereAs(text, computerOf(state, facts)) : undefined;
}

/* What to draw */

type Button = PhoneSignInStep["buttons"][number];

function button(id: string, label: string, busy?: boolean): Button {
  return { id, label, tone: "plain", ...(busy ? { busy } : {}) };
}

function primary(id: string, label: string, busy?: boolean): Button {
  return { ...button(id, label, busy), tone: "primary" };
}

export function forgeStep(state: PhoneSignInState, facts: PhoneSignInFacts): PhoneSignInStep {
  const forge = state.forge ?? { at: "choose" as const };
  const computer = computerOf(state, facts);
  const host = forge.host ?? "";
  const name = placeName(host, facts, state);
  const step = (title: string, more: Partial<PhoneSignInStep> = {}): PhoneSignInStep => ({
    id: ["forge", forge.at, state.deviceId, forge.kind, host, forge.key].filter(Boolean).join(":"),
    title,
    lines: [],
    choices: [],
    links: [],
    buttons: [],
    ...more,
  });
  const cancel = button("cancel", m.settingsForgeCancel());
  const close = button("close", m.settingsAddProjectClose());
  const title = m.settingsForgeSignInTo({ host: name });
  const foot = m.settingsPhoneConnectKeeps({ computer });
  const busy = state.pending !== undefined || state.working !== undefined;
  if (!facts.canChange)
    return step(m.settingsIntegrationsPlacesTitle(), {
      lines: [m.settingsPhoneForgeThere({ home: facts.home })],
      buttons: [close],
    });

  switch (forge.at) {
    case "needed":
      return neededStep(state, facts, { step, close, computer });
    case "choose": {
      const places = placesOf(state, facts);
      return step(m.settingsPhoneForgeAdd(), {
        choices: places
          ? [
              ...(places.hosts.some((entry) => entry.host === GITHUB_HOST)
                ? [{ id: "host:github", label: placeName(GITHUB_HOST, facts, state) }]
                : []),
              ...(places.servers ?? []).map((server) => ({
                id: `server:${server.kind}`,
                label: server.name,
              })),
            ]
          : [],
        ...(places ? {} : { waiting: m.settingsForgeChecking() }),
        foot: m.settingsPhoneConnectStay({ computer }),
      });
    }
    case "address": {
      const kind = forge.kind ?? "github";
      const server = SERVER_VIEWS[kind];
      return step(m.settingsForgeSignInTo({ host: server.name }), {
        field: {
          label: m.settingsPhoneForgeAddress({ name: server.name }),
          placeholder: forgeAddressExample(kind),
          value: forge.address ?? keyFormStartHost(kind),
          secret: false,
          send: m.devicesJoinContinue(),
          sending: busy,
        },
        buttons: [cancel],
      });
    }
    case "ready":
      return step(title, {
        buttons: [primary("go", m.settingsForgeSignIn(), busy), cancel],
        foot,
      });
    case "how":
      return step(title, {
        choices: [
          {
            id: "use-key",
            label: m.settingsPhoneForgeUseKey(),
            note: m.settingsPhoneForgeUseKeyNote({ host }),
          },
          {
            id: "use-code",
            label: m.settingsPhoneForgeUseCode(),
            note: m.settingsPhoneForgeUseCodeNote({ host }),
          },
        ],
        buttons: [cancel],
      });
    case "key": {
      const kind = forge.kind ?? "github";
      const scopes = forgeKeyScopesText(kind, host);
      const page = forgeKeyPlace(kind, host);
      return step(title, {
        lines: [
          page === host
            ? m.settingsPhoneForgeKeyIntro({ host })
            : m.settingsPhoneForgeKeyIntroAtlassian(),
          ...(scopes ? [scopes] : []),
        ],
        field: {
          label: m.settingsPhoneForgeKey(),
          secret: true,
          send: m.settingsForgeSignIn(),
          sending: busy,
          held: true,
        },
        buttons: [button("open-key", m.settingsForgeMakeKey({ host: page })), cancel],
        foot,
      });
    }
    case "browser": {
      const registered = heldOf(state, facts)?.applicationId !== undefined;
      const problem = forge.end && (state.problem ?? startProblem(state, facts));
      return step(title, {
        ...(problem ? { problem } : {}),
        lines: registration(host, registered),
        field: {
          label: FORGE_BROWSER_WORDS.applicationId,
          ...(forge.applicationId ? { value: forge.applicationId } : {}),
          secret: false,
          send: FORGE_BROWSER_WORDS.start,
          sending: busy,
        },
        buttons: [
          button("open-applications", m.settingsForgeBrowserOpenApplications({ host })),
          ...(registered ? [] : [button("copy-command", m.settingsPhoneForgeCopyRedirect())]),
          button("use-key", m.settingsPhoneForgeUseKey()),
          cancel,
        ],
        foot,
      });
    }
    case "code":
      if (!facts.reached)
        return step(title, {
          lines: [m.settingsPhoneConnectOutOfReach({ computer: facts.home })],
          buttons: [cancel],
          foot,
        });
      if (!forge.code)
        return step(title, { waiting: m.settingsForgeStarting(), buttons: [cancel], foot });
      return step(title, {
        lines: [m.accountsCodeStepEnter({ site: host })],
        code: forge.code.userCode,
        waiting: m.accountsCodeStepWaiting({ site: host }),
        buttons: [primary("copy-open", m.accountsCodeStepCopyAndOpen({ site: host })), cancel],
        foot,
      });
    case "ended": {
      const expired = forge.end === "expired";
      const browser = forge.starts === "browser";
      return step(title, {
        problem: expired
          ? m.settingsForgeCodeExpired()
          : forge.end === "stopped"
            ? m.settingsPhoneConnectStopped({ computer })
            : (state.problem ??
              (browser ? startProblem(state, facts) : m.settingsForgeUnreachable({ host: name }))),
        buttons: [
          primary("retry", expired ? m.settingsForgeNewCode() : m.settingsForgeTryAgain(), busy),
          cancel,
        ],
      });
    }
    case "connected": {
      const made = placesOf(state, facts)?.signIns.find(
        (entry) => entry.host === host && (!forge.key || keyOf(entry) === forge.key),
      );
      return step(m.settingsPhoneForgeDone({ host: name, computer }), {
        lines: made?.login ? [m.settingsPhoneForgeAs({ login: made.login })] : [],
        buttons: [primary("done", m.settingsDevicesDone())],
      });
    }
    case "manage":
    case "out":
      return heldStep(state, facts, { step, cancel, close, computer, busy });
  }
}

/** Why a registered application's sign-in did not start, as the home last said. */
function startProblem(state: PhoneSignInState, facts: PhoneSignInFacts): string {
  const host = state.forge?.host ?? "";
  const problem = facts.forges?.ended?.host === host ? facts.forges.ended.problem : undefined;
  return forgeStartProblemText(state.deviceId ? undefined : problem, host);
}

type Parts = {
  step: (title: string, more?: Partial<PhoneSignInStep>) => PhoneSignInStep;
  close: Button;
  computer: string;
};

/** A project that waits after its Add, before anything asks the owner. */
function neededStep(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  { step, close, computer }: Parts,
): PhoneSignInStep {
  const waits = waitingOf(state, facts);
  const host = placeName(waits?.host ?? "", facts, state);
  const project = waits?.project ?? state.forge?.project ?? "";
  const busy = state.pending !== undefined;
  if (!waits?.block)
    return step(m.settingsForgeSignInTo({ host }), {
      lines: [m.settingsPhoneForgeWaits({ project })],
      buttons: [primary("go", m.settingsForgeSignIn(), busy), close],
      foot: m.settingsPhoneConnectStay({ computer }),
    });
  const { kind, organization } = waits.block;
  const again = m.settingsPhoneForgeOrgAgain({ project });
  const buttons = (page: string) => [
    primary("open-organization", page),
    button("again", m.settingsForgeSignInAgain(), busy),
    close,
  ];
  return kind === "sso"
    ? step(m.cardOrganizationSignOnTitle({ organization, host }), {
        lines: [again],
        buttons: buttons(m.cardOrganizationSignOnLink({ organization, host })),
      })
    : step(m.cardOrganizationApproveTitle({ organization, host }), {
        lines: [m.cardOrganizationApproveHow({ host }), again],
        buttons: buttons(m.cardOrganizationApproveLink({ host })),
        foot: m.settingsPhoneForgeCliThere({ computer }),
      });
}

/** One sign-in: who it is, and the way to make it again or take it away. */
function heldStep(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  { step, cancel, close, computer, busy }: Parts & { cancel: Button; busy: boolean },
): PhoneSignInStep {
  const held = heldOf(state, facts);
  if (!held)
    return placesOf(state, facts)
      ? step(m.settingsIntegrationsPlacesTitle(), {
          lines: [m.settingsPhoneForgeGone({ computer })],
          buttons: [close],
        })
      : step(m.settingsIntegrationsPlacesTitle(), {
          waiting: m.settingsForgeChecking(),
          buttons: [close],
        });
  const host = placeName(held.host, facts, state);
  if (state.forge?.at === "out")
    return step(m.settingsPhoneForgeReasonOut({ host, computer }), {
      lines: [m.settingsPhoneForgeOutAsk({ computer, host })],
      buttons: [{ ...button("out-yes", m.settingsForgeSignOut(), busy), tone: "danger" }, cancel],
    });
  const cli = held.way === "cli";
  const lapsed = held.state === "needs_reauth";
  const again = lapsed ? primary : button;
  return step(host, {
    lines: [
      ...(held.login ? [m.settingsPhoneForgeAs({ login: held.login })] : []),
      ...(cli
        ? [m.settingsPhoneForgeCliAgain({ computer })]
        : lapsed
          ? [m.settingsForgeSignInAgainSay()]
          : held.state === "unavailable"
            ? [m.settingsForgeUnreachable({ host })]
            : state.forge?.card && held.host === GITHUB_HOST
              ? [m.settingsPhoneForgeOrgStops({ host, computer })]
              : []),
    ],
    buttons: [
      ...(cli ? [] : [again("again", m.settingsForgeSignInAgain(), busy)]),
      { ...button("out", m.settingsForgeSignOut()), tone: "danger" },
    ],
    foot: m.settingsPhoneConnectStay({ computer }),
  });
}

/** How to register GitLab's application once per server, in GitLab's own words for its page. */
function registration(host: string, registered: boolean): string[] {
  if (registered) return [m.settingsForgeBrowserIntro({ host })];
  return [
    m.settingsForgeBrowserStepOpen({ host, add: m.settingsForgeBrowserGitlabAdd() }),
    m.settingsForgeBrowserStepName({
      name: "Infinitary", // i18n-exempt: the application's name, a product name
      field: m.settingsForgeBrowserGitlabRedirect(),
      redirect: forgeBrowserRedirect(host),
    }),
    m.settingsForgeBrowserStepScopes({
      confidential: m.settingsForgeBrowserGitlabConfidential(),
      api: "api", // i18n-exempt: GitLab's scope names, as GitLab names them
      write: "write_repository", // i18n-exempt: GitLab's scope names, as GitLab names them
    }),
    m.settingsForgeBrowserStepGrant({ grant: FORGE_BROWSER_WORDS.deviceGrant }),
    m.settingsForgeBrowserStepSave({
      id: m.settingsForgeBrowserGitlabApplicationId(),
      secret: m.settingsForgeBrowserGitlabSecret(),
    }),
    FORGE_BROWSER_WORDS.requires,
  ];
}
