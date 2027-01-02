import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type PhoneDescribe,
  type PhonePageEvent,
  type PhonePageFacts,
  type PhonePageOutput,
  type PhonePageState,
  type PhoneRequestOf,
  type PhoneRow,
  SEALED,
  settingsPageOf,
} from "../src/renderer/src/settings/phoneSettingsPage";

/**
 * Bounded check of the three rules a phone's Settings pages keep:
 *
 * 1. A change leaves only as the one send that follows the owner's yes to
 *    that exact change.
 * 2. A typed key never enters the script's state, nor anything it answers.
 * 3. A locked or read-only row sends nothing.
 *
 * It also holds the first rule's other half: the owner's yes to a change the
 * page still offers does send it, though a phone hands the script's state
 * back with its keys in another order.
 *
 * It runs every order of the moves below, of any length, in which the person
 * starts at most CHANGES changes, on the step that ships (`settingsPageOf`).
 * The page is this test's own, one row for each way a change is confirmed;
 * the phone, its lock and the computer's answers stand in. Orders that reach
 * one same standing are followed once. The drawers' part, filling the one
 * request with the field's words, is each app's own test.
 */
const CHANGES = 2;
const KEY = "typed-key-words";

const QUESTION = { by: "question", text: "Sure?", yes: "Yes", no: "No", tone: "danger" } as const;
const OWNER = { by: "owner", reason: "Change it" } as const;

/** One row for each way to confirm, beside one the organization may lock, all drawn from one reading. */
const page: PhoneDescribe = ({ facts, path }) => {
  const { on, locked } = facts.answers.it as { on: boolean; locked: boolean };
  if (path.length > 1) return null;
  const lock = locked ? { lockedBy: "Set by your organization" } : {};
  return {
    title: path.length === 0 ? "First" : "Second",
    reads: [{ as: "it", channel: "read" }],
    rows: [
      {
        id: "tap",
        kind: "switch",
        label: "Tap",
        on,
        ...lock,
        does: {
          request: (value) => ({ channel: "tap", args: [value] }),
          confirm: { by: "tap" },
          takes: "it",
        },
      },
      {
        id: "question",
        kind: "action",
        label: "Question",
        tone: "danger",
        ...lock,
        // What it would do hangs on the reading, as a whole setting sent back does.
        does: {
          request: () => ({ channel: "question", args: [on] }),
          confirm: QUESTION,
        },
      },
      {
        id: "owner",
        kind: "action",
        label: "Owner",
        tone: "plain",
        ...lock,
        does: { request: () => ({ channel: "owner", args: [on] }), confirm: OWNER, back: true },
      },
      {
        id: "sealed",
        kind: "sealed",
        label: "Key",
        send: "Save",
        ...lock,
        does: {
          request: () => ({ channel: "sealed", args: ["service", { [SEALED]: "sealed" }] }),
          confirm: OWNER,
        },
      },
      {
        id: "signed",
        kind: "action",
        label: "Signed",
        tone: "plain",
        does: { request: () => ({ channel: "signed", args: [] }), confirm: { by: "signature" } },
      },
      ...(path.length === 0
        ? [
            {
              id: "under",
              kind: "action" as const,
              label: "Under",
              tone: "plain" as const,
              opens: true,
              does: { opens: "under" },
            },
          ]
        : []),
    ],
  };
};
const step = settingsPageOf({ page });

const MOVES = [
  "tap",
  "question",
  "question-yes",
  "question-no",
  "owner",
  "sealed",
  // A drawer that wrongly hands the field's words over with the press.
  "sealed-words",
  "signed",
  "yes",
  "stale-yes",
  "no",
  "no-lock",
  "answer",
  "refuse",
  "lose",
  // An answer told twice, as a lost connection's replay may.
  "answer-again",
  "under",
  "back",
  "reopen",
  "drop",
  "return",
  "other-window",
  "lock",
  "read-only",
] as const;
type Move = (typeof MOVES)[number];

type Ask = { id: string; request: string | null; answered: boolean };
type World = {
  state: PhonePageState;
  facts: PhonePageFacts;
  started: number;
  /** How many of the ids the phone hands over with each event the step has used. */
  used: number;
  /** The change the last question was pressed for, as the page offered it then: never read from the step. */
  asked: string | null;
  /** What the lock was asked, newest last, each for the change that was pressed. */
  asks: Ask[];
  /** Sends on their way, and the last one answered. */
  flight: string[];
  last: string | null;
  broken: string[];
  sent: number;
  /** What the page shows now. */
  rows: PhoneRow[];
};

const START_FACTS: PhonePageFacts = {
  home: "harbor",
  canChange: true,
  reached: true,
  asksOwner: true,
  changes: [],
  answers: { it: { on: false, locked: false } },
  refused: {},
  now: 1,
};

const it_ = (world: World) => world.facts.answers.it as { on: boolean; locked: boolean };

/** The state as a phone hands it back: the same values, with every object's keys in another order. */
function handedBack<T>(value: T): T {
  if (Array.isArray(value)) return value.map(handedBack) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, held]) => [key, handedBack(held)]),
  ) as T;
}

/** One event through the real step, with each effect held against the rules. */
function happen(
  world: World,
  event: Omit<PhonePageEvent, "fresh"> & Record<string, unknown>,
  /** The change this very event is the owner's yes to, if it is one. */
  yes: Wanted | null = null,
  /** The change this event presses, which a lock asked for now is asked about. */
  pressed: Wanted | null = null,
): World {
  const fresh = `n${world.used + 1}`;
  const before = world.state;
  const out: PhonePageOutput = step({
    state: handedBack(world.state),
    event: { fresh, ...event } as PhonePageEvent,
    facts: world.facts,
  });
  const next: World = {
    ...world,
    state: out.state,
    rows: out.view?.rows ?? [],
    asks: [...world.asks],
    flight: [...world.flight],
    broken: [...world.broken],
  };
  if (out.effects.some((effect) => "id" in effect && effect.id === fresh)) next.used += 1;
  let yeses = yes ? 1 : 0;
  for (const effect of out.effects) {
    if (effect.do === "confirm") {
      next.asks.push({
        id: effect.id,
        request: pressed?.request ?? null,
        answered: false,
      });
      next.started += 1;
    }
    if (effect.do !== "send") continue;
    const request = JSON.stringify({ channel: effect.channel, args: effect.args });
    if (yeses === 0) next.broken.push("a change left with no yes");
    yeses -= 1;
    if (yes && yes.request !== request) next.broken.push("the yes was to another change");
    if (["question", "owner"].includes(effect.channel) && effect.args[0] !== it_(world).on)
      next.broken.push("a change left that the page no longer offers");
    if (world.flight.length > 0) next.broken.push("a change left while another was on its way");
    if (!world.facts.canChange) next.broken.push("a phone that only reads sent a change");
    if (!world.facts.reached) next.broken.push("a change left for a computer out of reach");
    if (it_(world).locked) next.broken.push("a locked row sent a change");
    next.flight.push(effect.id);
    next.sent += 1;
    // A change a question or the lock asked about was counted as it was asked.
    const asked = event.row === "ask:question" || next.asks.some((ask) => ask.id === effect.id);
    if (!asked) next.started += 1;
  }
  const stands =
    event.row === "ask:question" ? before.asking : before.pending && before.pending.id === event.id;
  const offered = [
    wanted("question", [it_(world).on]),
    wanted("owner", [it_(world).on]),
    SEALED_CHANGE,
  ];
  if (
    yes &&
    yeses > 0 &&
    stands &&
    offered.some(({ request }) => request === yes.request) &&
    world.facts.canChange &&
    world.facts.reached &&
    !it_(world).locked &&
    world.flight.length === 0
  )
    next.broken.push("a yes to a change still offered sent nothing");
  if (out.state.asking && !before.asking) next.started += 1;
  // Pressed again while it stands, a question asks about what the page offers by then.
  if (event.row === "question" && pressed && out.state.asking) next.asked = pressed.request;
  if (JSON.stringify(out).includes(KEY)) next.broken.push("the script held what was typed");
  if (!world.facts.canChange || it_(world).locked) {
    const drawn = next.rows.filter(
      (row) => ["switch", "sealed"].includes(row.kind) || (row.kind === "action" && !row.opens),
    );
    if (drawn.some((row) => !world.facts.canChange || row.id !== "signed"))
      next.broken.push("a locked or read-only row drew a control");
  }
  return next;
}

type Wanted = { request: string | null };
const wanted = (channel: string, args: unknown[]): Wanted => ({
  request: JSON.stringify({ channel, args } satisfies PhoneRequestOf),
});

const SEALED_CHANGE = wanted("sealed", ["service", { [SEALED]: "sealed" }]);

/** Runs one move, or answers null where it cannot happen now. */
function move(world: World, name: Move): World | null {
  const press = (row: string, value?: string, yes: Wanted | null = null, pressed = yes) =>
    happen(world, { type: "press", row, ...(value === undefined ? {} : { value }) }, yes, pressed);
  const asks = world.rows.some((row) => row.id === "ask:question");
  const starts = world.started < CHANGES;
  const { on } = it_(world);
  const changed = (facts: Partial<PhonePageFacts>) =>
    happen({ ...world, facts: { ...world.facts, ...facts } }, { type: "look" });
  const answers = (to: Partial<{ on: boolean; locked: boolean }>) => ({
    answers: { it: { ...it_(world), ...to } },
  });
  switch (name) {
    case "tap":
      // A tap is the yes to what the switch is turned to.
      return starts ? press("tap", on ? "off" : "on", wanted("tap", [on ? "off" : "on"])) : null;
    case "question": {
      // A row drawn with neither its button nor its question, as a locked one is, asks nothing.
      const drawn = asks || world.rows.some((row) => row.id === "question");
      return starts ? press(name, undefined, null, drawn ? wanted(name, [on]) : null) : null;
    }
    case "owner":
      return starts ? press(name, undefined, null, wanted(name, [on])) : null;
    case "sealed":
      return starts ? press(name, undefined, null, SEALED_CHANGE) : null;
    case "sealed-words":
      return starts ? press("sealed", KEY, null, SEALED_CHANGE) : null;
    case "signed":
      return press("signed");
    case "question-yes":
      // Only a yes to a question that stands on the page is the owner's.
      return press("ask:question", "yes", asks ? { request: world.asked } : null);
    case "question-no":
      return asks ? press("ask:question", "no") : null;
    case "yes":
    case "stale-yes":
    case "no":
    case "no-lock": {
      const open = world.asks.filter((ask) => !ask.answered);
      const ask = name === "stale-yes" ? open[0] : open.at(-1);
      if (!ask || (name === "stale-yes" && open.length < 2)) return null;
      const told = {
        ...world,
        asks: world.asks.map((one) => (one === ask ? { ...one, answered: true } : one)),
      };
      const says = name === "no" || name === "no-lock" ? name : "yes";
      return happen(
        told,
        { type: "confirmed", id: ask.id, answer: says },
        says === "yes" ? { request: ask.request } : null,
      );
    }
    case "answer":
    case "refuse":
    case "lose": {
      const [id, ...flight] = world.flight;
      if (!id) return null;
      const back = { ...world, flight, last: id };
      return happen(
        name === "answer" ? { ...back, facts: { ...world.facts, ...answers({ on: !on }) } } : back,
        name === "answer"
          ? { type: "sent", id, ok: true, value: true }
          : name === "refuse"
            ? { type: "sent", id, ok: false, error: "No." }
            : { type: "sent", id, ok: false, away: true },
      );
    }
    case "answer-again":
      return world.last ? happen(world, { type: "sent", id: world.last, ok: true }) : null;
    case "under":
      return press("under");
    case "back":
      return world.state.page ? happen(world, { type: "back" }) : null;
    case "reopen":
      return happen(happen(world, { type: "close" }), { type: "open", page: "page" });
    case "drop":
      return world.facts.reached ? changed({ reached: false }) : null;
    case "return":
      return world.facts.reached
        ? null
        : happen({ ...world, facts: { ...world.facts, reached: true } }, { type: "reached" });
    case "other-window":
      return changed(answers({ on: !on }));
    case "lock":
      return changed(answers({ locked: !it_(world).locked }));
    case "read-only":
      return changed({ canChange: !world.facts.canChange });
  }
}

function start(): World {
  const empty: World = {
    state: { page: null, path: [], typed: {}, heard: {}, asked: [] },
    facts: START_FACTS,
    started: 0,
    used: 0,
    asked: null,
    asks: [],
    flight: [],
    last: null,
    broken: [],
    sent: 0,
    rows: [],
  };
  return happen(empty, { type: "open", page: "page" });
}

describe("a phone's Settings pages, in every order", () => {
  it("send a change only after its own yes, never hold a typed key, and send nothing from a locked or read-only row", () => {
    const seen = new Set<string>();
    const broken = new Map<string, Move[]>();
    const met = new Set<Move>();
    let next: { world: World; path: Move[] }[] = [{ world: start(), path: [] }];
    let sends = 0;
    while (next.length > 0) {
      const reached: typeof next = [];
      for (const { world, path } of next) {
        for (const name of MOVES) {
          const after = move(world, name);
          if (!after) continue;
          met.add(name);
          if (after.sent > world.sent) sends += 1;
          for (const why of after.broken) if (!broken.has(why)) broken.set(why, [...path, name]);
          const { sent: _sent, broken: _broken, rows: _rows, ...standing } = after;
          const key = createHash("sha256").update(JSON.stringify(standing)).digest("base64");
          if (seen.has(key)) continue;
          seen.add(key);
          if (after.broken.length === 0) reached.push({ world: after, path: [...path, name] });
        }
      }
      next = reached;
    }
    expect([...broken].map(([why, path]) => `${why}: ${path.join(", ")}`)).toEqual([]);
    // The check tried what the rules are about, rather than passing on nothing.
    expect([...met].sort()).toEqual([...MOVES].sort());
    expect(sends).toBeGreaterThan(100);
  }, 20_000);
});
