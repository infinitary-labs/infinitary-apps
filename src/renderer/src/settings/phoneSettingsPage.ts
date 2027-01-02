import * as m from "@shared/i18n/messages.generated";

/**
 * A page of the computer's Settings on a phone (docs/ios.md, "Settings pages
 * that change"): rows of a closed list of kinds, described once and drawn by
 * the iPhone and iPad app, the Android app and the browser's phone layout
 * with their own controls. One pure step, `settingsPageOf`, goes from what
 * was and what happened to what is, what to draw and what to do, so no
 * drawer holds a rule or a sentence of its own.
 *
 * Three rules hold in any order of presses, answers, drops and replies:
 *
 * - a change leaves only as the one `send` that follows the owner's yes to
 *   that exact change; a tap is the yes of a row whose `confirm` is `tap`;
 * - what is typed in a `sealed` row never enters this script. Its request
 *   holds a hole (`SEALED`), which the drawer fills with what the field held
 *   at the press, in that one send and nowhere else;
 * - a row draws no control on a phone that may only read, or where the
 *   person's organization sets the value, and only a drawn control acts.
 */

/* What a page is made of */

export type PhoneRowTone = "plain" | "primary" | "danger";

/** One row. A page that needs another kind adds it here and to every drawer at once. */
export type PhoneRow = { id: string } & (
  | { kind: "line"; label: string; value?: string; note?: string }
  | { kind: "note"; text: string; tone?: "warn" }
  /** Heads the rows under it, until the next group. */
  | { kind: "group"; label?: string; note?: string }
  | { kind: "switch"; label: string; note?: string; on: boolean; off?: boolean; busy?: boolean }
  | {
      kind: "pick";
      label: string;
      note?: string;
      value: string;
      options: { id: string; label: string; note?: string; off?: boolean }[];
      off?: boolean;
      busy?: boolean;
    }
  | {
      kind: "text" | "long-text";
      label: string;
      note?: string;
      value: string;
      placeholder?: string;
      /** The button that saves; absent, the page follows every keystroke, as a search does. */
      send?: string;
      off?: boolean;
      busy?: boolean;
    }
  /** A key or password. `standing` says what is kept now, never any of it. */
  | {
      kind: "sealed";
      label: string;
      note?: string;
      standing?: string;
      placeholder?: string;
      send: string;
      off?: boolean;
      busy?: boolean;
    }
  | {
      kind: "amount";
      label: string;
      note?: string;
      value: string;
      /** Its unit as it is read, on the side it is read on. */
      before?: string;
      after?: string;
      min: number;
      max?: number;
      send: string;
      off?: boolean;
      busy?: boolean;
    }
  /** Times of day as `HH:MM`. */
  | {
      kind: "hours";
      label: string;
      note?: string;
      from: string;
      to: string;
      send: string;
      off?: boolean;
      busy?: boolean;
    }
  | {
      kind: "action";
      label: string;
      value?: string;
      note?: string;
      tone: PhoneRowTone;
      /** It opens a page rather than doing something. */
      opens?: boolean;
      off?: boolean;
      busy?: boolean;
    }
  | { kind: "question"; text: string; yes: string; no: string; tone: PhoneRowTone }
  | { kind: "copy"; label?: string; text: string }
  | { kind: "link"; label: string; url: string }
  /** `share` from 0 to 1; absent, how far along it is is not known. */
  | { kind: "progress"; label: string; share?: number }
);

export type PhoneRowKind = PhoneRow["kind"];

/** Where the drawer puts a sealed field's words: in the one request, by the row that holds them. */
export const SEALED = "$sealed";

export type PhoneRequestOf = { channel: string; args: unknown[] };

/**
 * How sure a change must be before it leaves, as the plan for phone Settings
 * ranks them: a tap; a question on the page; the owner's Face ID, fingerprint
 * or passcode, refused on a phone with none; a signature the computer checks.
 */
export type PhoneConfirm =
  | { by: "tap" }
  | { by: "question"; text: string; yes: string; no: string; tone: PhoneRowTone }
  | { by: "owner"; reason: string }
  | { by: "signature" };

/** What a control does. Exactly one of these, so the engine below is the only code that acts. */
export type PhoneDoes =
  /** Opens a page under this one. */
  | { opens: string }
  /** Keeps what is typed while this page is open, for a search. */
  | { keeps: true }
  | {
      /** The request for what the row was set to; null for a value the row does not offer. */
      request: (value: string) => PhoneRequestOf | null;
      confirm: PhoneConfirm;
      /** The reading the answer replaces, so the page never waits for a second one. */
      takes?: string;
      /** Readings a made change leaves out of date. */
      rereads?: string[];
      /** The answer itself is drawn (`At.heard`). */
      hears?: boolean;
      /** Goes back a page once made. */
      back?: boolean;
      /** The computer may take minutes, which never counts as a computer that stopped answering. */
      long?: boolean;
    };

/** A row with what its control does, or who set its value for the person. */
export type PhoneDescribed = PhoneRow & {
  does?: PhoneDoes;
  /** The organization sets it: the line naming where (docs/managed-policy.md). */
  lockedBy?: string;
};

export type PhoneReading = { as: string; channel: string; args?: unknown[] };

export type PhoneDescription = {
  title: string;
  rows: PhoneDescribed[];
  /** What the page is drawn from, each read once as it is first needed. */
  reads: PhoneReading[];
};

export type PhonePageFacts = {
  home: string;
  /** This phone may change things on the home, or cannot tell while it is out of reach. */
  canChange: boolean;
  /** Why it may not, in the phone's own words. */
  why?: string;
  /** The home answers now. */
  reached: boolean;
  /** This device can ask its owner for Face ID, a fingerprint or a passcode, which a browser cannot. */
  asksOwner: boolean;
  /** The contract changes the home lists; null for a page the home itself serves, which is never older. */
  changes: string[] | null;
  /** Each reading by its name (`PhoneReading.as`), once it answered. */
  answers: Record<string, unknown>;
  /** Each reading the home refused, in its words. */
  refused: Record<string, string>;
  now: number;
};

/** What a page is described from. */
export type PhonePageAt = {
  facts: PhonePageFacts;
  /** The pages opened under this one, outermost first. */
  path: readonly string[];
  /** What a field that `keeps` holds. */
  typed: (row: string) => string;
  /** The last answer a row that `hears` got. */
  heard: (row: string) => unknown;
  /** The home lists this contract change. */
  has: (change: string) => boolean;
};

/** A page, or null where what the path names is gone. */
export type PhoneDescribe = (at: PhonePageAt) => PhoneDescription | null;

/* What goes between the script and a drawer */

export type PhonePageState = {
  /** The open page; null while none is. */
  page: string | null;
  path: string[];
  typed: Record<string, string>;
  heard: Record<string, unknown>;
  /** The readings asked for, by name and request. */
  asked: string[];
  /** A question on the page, and the change a yes to it makes. */
  asking?: { row: string; value: string; request: PhoneRequestOf };
  /** The owner's check, and the change a yes to it makes. */
  pending?: { id: string; row: string; value: string; request: PhoneRequestOf };
  /** The one change on its way. */
  sending?: {
    id: string;
    row: string;
    value: string;
    page: string;
    rereads?: string[];
    hears?: boolean;
    back?: boolean;
  };
  problem?: { row: string; text: string };
};

export type PhonePageEvent = {
  /** A name the app makes at random for each event, which the change it starts carries. */
  fresh: string;
} & (
  | { type: "open"; page: string; path?: string[] }
  /** `value`: `on` or `off`, an option's id, or what a field holds; never a sealed field's words. */
  | { type: "press"; row: string; value?: string }
  | { type: "back" }
  | { type: "close" }
  | { type: "confirmed"; id: string; answer: "yes" | "no" | "no-lock" }
  /** A `send` came back; `away` when the home did not answer, so nobody knows whether it was made. */
  | { type: "sent"; id: string; ok: boolean; value?: unknown; error?: string; away?: boolean }
  /** The home answers again, or the app is back in front. */
  | { type: "reached" }
  /** Something it is drawn from changed. */
  | { type: "look" }
);

export type PhonePageEffect =
  /** Ask the owner; `sealed` names the row whose field is held as it is now. */
  | { do: "confirm"; id: string; reason: string; sealed?: string }
  | ({
      do: "send";
      id: string;
      /** The reading its answer replaces. */
      takes?: string;
      /** The row whose held words fill the request's hole. */
      sealed?: string;
      long?: boolean;
    } & PhoneRequestOf)
  | { do: "read"; reads: PhoneReading[] }
  | { do: "close" };

export type PhonePageView = {
  /** Stable while it is the same page, so a draft dies with it. */
  id: string;
  title: string;
  /** Under another page: the way back shows. */
  under: boolean;
  rows: PhoneRow[];
  /** What went wrong, under the row it names; a row that is gone leaves it to the page's top. */
  problem?: { row?: string; text: string };
};

export type PhonePageInput = {
  state: PhonePageState | null;
  event: PhonePageEvent;
  facts: PhonePageFacts;
};

export type PhonePageOutput = {
  state: PhonePageState;
  /** Nothing to draw: no page is open. */
  view: PhonePageView | null;
  effects: PhonePageEffect[];
};

const NONE: PhonePageState = { page: null, path: [], typed: {}, heard: {}, asked: [] };

/** The one step over every page in `pages`. */
export function settingsPageOf(pages: Readonly<Record<string, PhoneDescribe>>) {
  return ({ state, event, facts }: PhonePageInput): PhonePageOutput => {
    const effects: PhonePageEffect[] = [];
    const described = (from: PhonePageState) => describe(pages, from, facts);
    const next = settle(turn(state ?? NONE, event, facts, described, effects), described, effects);
    return { state: next, view: draw(next, facts, described(next)), effects };
  };
}

type Described = (state: PhonePageState) => PhoneDescription | null;

function describe(
  pages: Readonly<Record<string, PhoneDescribe>>,
  state: PhonePageState,
  facts: PhonePageFacts,
): PhoneDescription | null {
  const page = state.page === null ? undefined : pages[state.page];
  return (
    page?.({
      facts,
      path: state.path,
      typed: (row) => state.typed[row] ?? "",
      heard: (row) => state.heard[row],
      has: (change) => facts.changes === null || facts.changes.includes(change),
    }) ?? null
  );
}

/* What happened */

function turn(
  state: PhonePageState,
  event: PhonePageEvent,
  facts: PhonePageFacts,
  described: Described,
  effects: PhonePageEffect[],
): PhonePageState {
  switch (event.type) {
    case "open":
      return { ...shut(state), page: event.page, path: event.path ?? [] };
    case "press":
      return state.page === null
        ? state
        : press(state, event.row, event.value ?? "", event.fresh, facts, described, effects);
    case "back":
      return state.path.length > 0 ? at(state, state.path.slice(0, -1)) : closed(state, effects);
    case "close":
      return closed(state, effects);
    case "confirmed":
      return confirmed(state, event, facts, described, effects);
    case "sent":
      return sent(state, event, described, effects);
    case "reached":
      // Everything is read again: what the page shows is never older than the last return.
      return { ...state, asked: [] };
    case "look":
      return state;
  }
}

/** Another page of the same kind: nothing asked, typed or refused on the last one comes along. */
function at(state: PhonePageState, path: string[]): PhonePageState {
  return { ...without(state, "asking", "pending", "problem"), path, typed: {} };
}

function closed(state: PhonePageState, effects: PhonePageEffect[]): PhonePageState {
  effects.push({ do: "close" });
  return shut(state);
}

/** No page, with a change still on its way kept, so the next page to open waits for its answer too. */
function shut({ sending }: PhonePageState): PhonePageState {
  return sending ? { ...NONE, sending } : NONE;
}

function press(
  state: PhonePageState,
  row: string,
  value: string,
  fresh: string,
  facts: PhonePageFacts,
  described: Described,
  effects: PhonePageEffect[],
): PhonePageState {
  // The owner is being asked about one change: nothing else starts meanwhile.
  if (state.pending) return state;
  const { asking } = state;
  if (asking && row === questionId(asking.row)) {
    const rest = without(state, "asking", "problem");
    return value === "yes"
      ? leave(rest, { ...asking, id: fresh }, facts, described, effects)
      : rest;
  }
  const clear = without(state, "asking", "problem");
  const control = controlOf(state, row, facts, described);
  if (!control?.does) return state;
  const { does } = control;
  if ("opens" in does) return at(clear, [...state.path, does.opens]);
  if ("keeps" in does) return { ...clear, typed: { ...state.typed, [row]: value } };
  // One change at a time, so an answer is always about the change the page shows.
  if (state.sending) return state;
  const asked = offers(control, value) ? does.request(value) : null;
  if (!asked) return clear;
  if (!facts.reached) return { ...clear, problem: { row, text: notSent(facts) } };
  const change = { row, value, request: asked };
  const there = () => ({
    ...clear,
    problem: { row, text: m.settingsPhoneConnectDoThere({ computer: facts.home }) },
  });
  switch (does.confirm.by) {
    case "tap":
      return leave(clear, { ...change, id: fresh }, facts, described, effects);
    case "question":
      return { ...clear, asking: change };
    case "owner":
      if (!facts.asksOwner) return there();
      effects.push({
        do: "confirm",
        id: fresh,
        reason: does.confirm.reason,
        ...(control.kind === "sealed" ? { sealed: row } : {}),
      });
      return { ...clear, pending: { id: fresh, ...change } };
    case "signature":
      // No phone signs a setting yet, so the change is made where it can be.
      return there();
  }
}

/** The owner's answer, to the one change it was asked about. */
function confirmed(
  state: PhonePageState,
  event: Extract<PhonePageEvent, { type: "confirmed" }>,
  facts: PhonePageFacts,
  described: Described,
  effects: PhonePageEffect[],
): PhonePageState {
  const { pending } = state;
  if (!pending || pending.id !== event.id) return state;
  const rest = without(state, "pending");
  if (event.answer === "yes") return leave(rest, pending, facts, described, effects);
  const text =
    event.answer === "no" ? m.settingsPhoneConnectNotConfirmed() : m.settingsPhoneNoLock();
  return { ...rest, problem: { row: pending.row, text } };
}

/**
 * The one place a change leaves from, after its yes. What the yes was to is
 * worked out again from what the page is drawn from now: a row that is gone,
 * locked or read only since, or a change that would now be another one, sends
 * nothing.
 */
function leave(
  state: PhonePageState,
  change: NonNullable<PhonePageState["pending"]>,
  facts: PhonePageFacts,
  described: Described,
  effects: PhonePageEffect[],
): PhonePageState {
  const { id, row, value } = change;
  const refused = (text: string) => ({ ...state, problem: { row, text } });
  if (!facts.reached) return refused(notSent(facts));
  const control = controlOf(state, row, facts, described);
  const does = control?.does && "request" in control.does ? control.does : null;
  const request = control && does && offers(control, value) ? does.request(value) : null;
  if (state.sending || !does || !same(request, change.request))
    return refused(m.settingsPhoneConnectNotConfirmed());
  effects.push({
    do: "send",
    id,
    ...change.request,
    ...(does.takes ? { takes: does.takes } : {}),
    ...(control?.kind === "sealed" ? { sealed: row } : {}),
    ...(does.long ? { long: true } : {}),
  });
  const { rereads, hears, back } = does;
  return { ...state, sending: { id, row, value, page: pageId(state), rereads, hears, back } };
}

function sent(
  state: PhonePageState,
  event: Extract<PhonePageEvent, { type: "sent" }>,
  described: Described,
  effects: PhonePageEffect[],
): PhonePageState {
  const { sending } = state;
  if (sending?.id !== event.id) return state;
  const rest = without(state, "sending");
  const here = sending.page === pageId(state);
  if (!event.ok) {
    const text = event.away
      ? m.phoneJoinUnconfirmed()
      : (event.error ?? m.settingsPhoneConnectNotConfirmed());
    return {
      ...rest,
      problem: { row: sending.row, text },
      // Nobody knows whether it was made, so the page reads what the computer holds. It is never sent again.
      ...(event.away ? { asked: [] } : {}),
    };
  }
  const reads = (described(state)?.reads ?? []).filter((one) => sending.rereads?.includes(one.as));
  if (reads.length > 0) effects.push({ do: "read", reads });
  const heard = sending.hears ? { ...rest.heard, [sending.row]: event.value } : rest.heard;
  return here && sending.back && state.path.length > 0
    ? { ...at(rest, state.path.slice(0, -1)), heard }
    : { ...rest, heard };
}

/** A page whose subject is gone goes back to the one it was opened from, and a page asks for what it is drawn from. */
function settle(
  state: PhonePageState,
  described: Described,
  effects: PhonePageEffect[],
): PhonePageState {
  let next = state;
  let page = described(next);
  while (!page && next.path.length > 0) {
    next = at(next, next.path.slice(0, -1));
    page = described(next);
  }
  if (!page) return next.page === null ? next : shut(next);
  const wanted = page.reads.filter((read) => !next.asked.includes(readKey(read)));
  if (wanted.length === 0) return next;
  effects.push({ do: "read", reads: wanted });
  return { ...next, asked: [...next.asked, ...wanted.map(readKey)] };
}

/* What the page says */

function readKey(read: PhoneReading): string {
  return JSON.stringify([read.as, read.channel, read.args ?? []]);
}

function pageId(state: PhonePageState): string {
  return JSON.stringify([state.page, ...state.path]);
}

function questionId(row: string): string {
  return `ask:${row}`;
}

function notSent(facts: PhonePageFacts): string {
  return m.settingsPhoneConnectNotSent({ computer: facts.home });
}

/** Whether two requests ask the same: an iPhone hands the state back with its keys in any order. */
function same(one: PhoneRequestOf | null, other: PhoneRequestOf): boolean {
  return one !== null && inKeyOrder(one) === inKeyOrder(other);
}

function inKeyOrder(request: PhoneRequestOf): string {
  return JSON.stringify(request, (_key, held: unknown) =>
    held && typeof held === "object" && !Array.isArray(held)
      ? Object.fromEntries(Object.entries(held).sort(([a], [b]) => (a < b ? -1 : 1)))
      : held,
  );
}

function rowOf(page: PhoneDescription | null, row: string): PhoneDescribed | undefined {
  return page?.rows.find((one) => one.id === row);
}

/** The control drawn for a row, or nothing where the row shows its value alone. */
function controlOf(
  state: PhonePageState,
  row: string,
  facts: PhonePageFacts,
  described: Described,
): PhoneDescribed | undefined {
  const found = rowOf(described(state), row);
  return found && acts(found, facts) && !("off" in found && found.off) ? found : undefined;
}

/** The one rule for who may act: moving about the page always, a change never on a locked row or a reading phone. */
function acts(row: PhoneDescribed, facts: PhonePageFacts): boolean {
  if (!row.does) return false;
  return !("request" in row.does) || (facts.canChange && row.lockedBy === undefined);
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Whether this is a value the drawn control can hold, other than the one it already holds. */
function offers(row: PhoneRow, value: string): boolean {
  switch (row.kind) {
    case "switch":
      return value === (row.on ? "off" : "on");
    case "pick":
      return (
        value !== row.value && row.options.some((option) => option.id === value && !option.off)
      );
    case "text":
    case "long-text":
      return value !== row.value;
    case "amount": {
      const amount = Number(value);
      return (
        value.trim() !== "" &&
        Number.isFinite(amount) &&
        amount >= row.min &&
        (row.max === undefined || amount <= row.max) &&
        amount !== Number(row.value)
      );
    }
    case "hours": {
      const [from = "", to = "", ...more] = value.split("-");
      return (
        more.length === 0 &&
        TIME.test(from) &&
        TIME.test(to) &&
        (from !== row.from || to !== row.to)
      );
    }
    // Whatever a drawer says a sealed field holds is never taken.
    case "sealed":
    case "action":
      return value === "";
    default:
      return false;
  }
}

/** A row's value without its control; nothing where a control was all it was. */
function asLine(row: PhoneDescribed): PhoneRow | null {
  const line = (label: string, value: string | undefined, note: string | undefined): PhoneRow => {
    const under = [note, row.lockedBy].filter(Boolean).join("\n");
    return {
      id: row.id,
      kind: "line",
      label,
      ...(value ? { value } : {}),
      ...(under ? { note: under } : {}),
    };
  };
  switch (row.kind) {
    case "switch":
      return line(
        row.label,
        row.on ? m.phoneSettingsStateOn() : m.phoneSettingsStateOff(),
        row.note,
      );
    case "pick": {
      const chosen = row.options.find((option) => option.id === row.value);
      return line(row.label, chosen?.label, chosen?.note ?? row.note);
    }
    case "text":
    case "long-text":
      return line(row.label, row.value, row.note);
    case "amount":
      return line(row.label, `${row.before ?? ""}${row.value}${row.after ?? ""}`, row.note);
    case "hours":
      return line(row.label, `${row.from}–${row.to}`, row.note);
    case "sealed":
      return line(row.label, row.standing, row.note);
    case "action":
      return row.value === undefined ? null : line(row.label, row.value, row.note);
    default:
      return row;
  }
}

/** The pressed row shows what was pressed until the computer answers, and every other change waits. */
function inFlight(row: PhoneRow, state: PhonePageState): PhoneRow {
  const { sending } = state;
  const held = sending && sending.page === pageId(state) ? sending : state.pending;
  if (!held || held.row !== row.id) return state.sending || state.pending ? waits(row) : row;
  switch (row.kind) {
    case "switch":
      return { ...row, on: held.value === "on", busy: true };
    case "pick":
    case "text":
    case "long-text":
    case "amount":
      return { ...row, value: held.value, busy: true };
    case "hours": {
      const [from = row.from, to = row.to] = held.value.split("-");
      return { ...row, from, to, busy: true };
    }
    case "sealed":
    case "action":
      return { ...row, busy: true };
    default:
      return row;
  }
}

function waits(row: PhoneRow): PhoneRow {
  if (row.kind === "action" && row.opens) return row;
  if ((row.kind === "text" || row.kind === "long-text") && !row.send) return row;
  return "label" in row && CONTROLS.has(row.kind) ? ({ ...row, off: true } as PhoneRow) : row;
}

const CONTROLS: ReadonlySet<PhoneRowKind> = new Set<PhoneRowKind>([
  "switch",
  "pick",
  "text",
  "long-text",
  "sealed",
  "amount",
  "hours",
  "action",
]);

function draw(
  state: PhonePageState,
  facts: PhonePageFacts,
  page: PhoneDescription | null,
): PhonePageView | null {
  if (!page) return null;
  const rows: PhoneRow[] = [];
  if (!facts.canChange && facts.why)
    rows.push({ id: "why", kind: "note", text: facts.why, tone: "warn" });
  for (const described of page.rows) {
    const { does: _does, lockedBy: _by, ...row } = described;
    const confirm = described.does && "request" in described.does ? described.does.confirm : null;
    // A question stands in its row's place, so one button at a time does the thing.
    if (state.asking?.row === row.id && confirm?.by === "question" && acts(described, facts)) {
      rows.push({
        id: questionId(row.id),
        kind: "question",
        text: confirm.text,
        yes: confirm.yes,
        no: confirm.no,
        tone: confirm.tone,
      });
      continue;
    }
    const drawn =
      !CONTROLS.has(row.kind) || acts(described, facts)
        ? inFlight(row as PhoneRow, state)
        : asLine(described);
    if (drawn) rows.push(drawn);
  }
  const { problem } = state;
  return {
    id: pageId(state),
    title: page.title,
    under: state.path.length > 0,
    rows,
    ...(problem
      ? {
          problem: {
            ...(rows.some((row) => row.id === problem.row) ? { row: problem.row } : {}),
            text: problem.text,
          },
        }
      : {}),
  };
}

function without(state: PhonePageState, ...keys: (keyof PhonePageState)[]): PhonePageState {
  const next = { ...state };
  for (const key of keys) delete next[key];
  return next;
}
