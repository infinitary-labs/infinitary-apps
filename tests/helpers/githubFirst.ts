/**
 * Every order of events over one bug labeled "needs reproduce", on the scripts that decide who tries
 * it: the lab's `pick`, the hand-off's `handoffFiles`, the half-hourly look's `hasNews` and the
 * list's `owedItems`, `triesOf` and `heldSteps`. Time moves by the hour. What the scripts do not
 * decide is the world's: when each runs, whether the lab has room, how a try ends, and the lab going
 * off and on again.
 */

import {
  type HandoffIndexItem,
  heldSteps,
  labNews,
  owedItems,
  triesOf,
} from "../../scripts/intake/owed-items.mjs";
import { hasNews } from "../../scripts/intake/reproduce/lab.mjs";
import { type LabDigest, type LedgerEntry, pick } from "../../scripts/intake/reproduce/list.mjs";
import type { LabEntry } from "../../scripts/intake/reproduce/settle.mjs";
import { handoffFiles } from "../../scripts/intake/shadow/handoff.mjs";

const HOUR = 3_600_000;
/** 1:00 AM in California, so the lab's day holds the whole search. */
const START = Date.parse("2026-12-28T09:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const ACT = iso(START - HOUR);
const NUMBER = 900;
const TAGS = ["v0.8.21"];
const LABELS = ["bug", "needs triage", "needs reproduce"];

const DIGEST: LabDigest = {
  actAt: ACT,
  version: "0.8.21",
  platform: "mac",
  steps: ["Open Settings"],
  seen: "It closes.",
  expected: "It opens.",
  errors: [],
};
/** The bug as its reader drew it: one GitHub can try, and one for each thing it lacks. */
export const BUGS = {
  plain: DIGEST,
  phone: { ...DIGEST, platform: "phone" },
  noVersion: { ...DIGEST, version: null },
  noSteps: { ...DIGEST, steps: [] },
  unread: null,
} satisfies Record<string, LabDigest | null>;

type Index = { items: HandoffIndexItem[]; lab?: { off: "paused" | "idle" | null } };
type Handoff = { at: number; index: Index };
export type World = {
  hour: number;
  off: boolean;
  /** When GitHub's try that runs now began. */
  trying: number | null;
  ledger: LedgerEntry[];
  results: LabEntry[];
  /** By when the page promises the crew the bug unless GitHub reproduced it, as an hour. */
  due: number | null;
  /** The newest hand-off first, and the one before it, which a lab run may have read just before. */
  handoffs: Handoff[];
  /** Whether the round the newest hand-off wakes ran. */
  read: boolean;
  /** Whether the half-hourly look ever missed its news for an hour. */
  missed: boolean;
  /** The hour of the crew's first reply, which changes the issue on GitHub. */
  answered: number | null;
  /** The crew's reproduce step: filed and not started, or begun. */
  step: "filed" | "begun" | null;
};
type Move = { name: string; to: World; begins?: "github" | "crew" };

export type Options = {
  bug: keyof typeof BUGS;
  /** A step filed before GitHub went first, which waits beside its waiting task. */
  filed: boolean;
  hours: number;
};

const now = (world: World) => START + world.hour * HOUR;
const issue = (world: World) => ({
  number: NUMBER,
  created_at: ACT,
  updated_at: iso(START + (world.answered ?? 0) * HOUR),
  comments: world.answered === null ? 0 : 1,
  user: { login: "reporter", type: "User" },
  author_association: "NONE",
  labels: LABELS.map((name) => ({ name })),
});
const replies = ({ answered }: World) =>
  answered === null
    ? []
    : [
        {
          issue_url: `https://api.github.com/repos/example-org/infinitary/issues/${NUMBER}`,
          created_at: iso(START + answered * HOUR),
          user: { login: "maintainer-1", type: "User" },
          author_association: "OWNER",
        },
      ];
const result = (world: World, status: LabEntry["status"]): LabEntry => ({
  number: NUMBER,
  actAt: ACT,
  version: "v0.8.21",
  runner: "macos-15",
  run: 1,
  startedAt: iso(START + world.trying! * HOUR),
  endedAt: iso(now(world)),
  status,
});

function handOver(world: World, bug: LabDigest | null, lab: "read" | "unread"): World {
  const digests = new Map(
    bug ? [[NUMBER, { actAt: ACT, digest: { number: NUMBER, ...bug } }] as const] : [],
  );
  const files = handoffFiles(
    [
      {
        number: NUMBER,
        createdAt: ACT,
        labels: ["needs reproduce"],
        allLabels: LABELS,
        comments: 0,
      },
    ],
    digests as unknown as Parameters<typeof handoffFiles>[1],
    new Map([[NUMBER, null]]),
    new Map(),
    lab === "read"
      ? { off: world.off ? "paused" : null, entries: world.results, now: now(world) }
      : null,
    {
      tags: lab === "read" ? TAGS : null,
      items: world.handoffs[0]?.index.items,
      labeledAt: new Map([[NUMBER, iso(START)]]),
      now: now(world),
    },
  );
  const index = files["index.json"] as Index;
  return {
    ...world,
    due: dueAfter(world, bug, lab),
    handoffs: [{ at: now(world), index }, ...world.handoffs].slice(0, 2),
    read: false,
  };
}

/**
 * The page's own times ("Who tries a bug"): at once for what GitHub cannot take, for a bug first
 * handed over while the lab is off and for a try that ended; 4 hours after a hand-off that says the
 * lab went off; else 12 hours after the bug got its label, as the search starts.
 */
function dueAfter(world: World, bug: LabDigest | null, lab: "read" | "unread"): number {
  const first = world.due === null;
  const known = world.due ?? 12;
  const cannot =
    !bug?.steps?.length || bug.platform === "phone" || (lab === "read" && !bug.version);
  const off = lab === "read" && world.off;
  if (!cannot && !off) return known;
  return Math.min(known, world.hour + (first ? 0 : 4));
}

/** One lab run with room, on a hand-off it read: whether it starts the bug. */
function labRun(world: World, bug: LabDigest | null, handoff: Handoff): World {
  const picked = pick({
    items: handoff.index.items as unknown as Parameters<typeof pick>[0]["items"],
    digests: new Map(bug ? [[NUMBER, bug]] : []),
    tags: TAGS,
    ledger: world.ledger,
    results: world.results,
    now: now(world),
    run: 1,
  });
  return picked.picked.some((entry) => entry.number === NUMBER)
    ? {
        ...world,
        trying: world.hour,
        ledger: picked.ledger,
      }
    : world;
}

/** One round by the page's words: it files and starts the step of a listed bug that is the crew's. */
function round(before: World, handoff: Handoff | undefined): World {
  const world =
    handoff && handoff === before.handoffs[0] && !before.read ? { ...before, read: true } : before;
  const saved = {
    open: [issue(world)],
    handoff: { index: handoff?.index.items ?? null },
    handedAt: handoff ? iso(handoff.at) : null,
  };
  const tries = triesOf(saved, now(world));
  const waiting = world.step ? [NUMBER] : [];
  const { batches } = owedItems({
    ...saved,
    comments: replies(world),
    permissions: { "maintainer-1": "admin" },
    local: {
      now: now(world),
      sends: true,
      news: labNews(saved.handoff.index),
      waiting,
      tries,
    },
  });
  if (world.step === "filed" && !heldSteps(tries, waiting).includes(NUMBER))
    return { ...world, step: "begun" };
  if (!batches.flat().includes(NUMBER)) return world;
  const begins = !world.step && tries.get(NUMBER)?.by === "crew";
  return {
    ...world,
    answered: world.answered ?? world.hour,
    step: begins ? "begun" : world.step,
  };
}

const begun = (from: World, to: World): Move["begins"] =>
  from.trying === null && to.trying !== null
    ? "github"
    : from.step !== "begun" && to.step === "begun"
      ? "crew"
      : undefined;
const reproduced = (world: World) => world.results.some((entry) => entry.status === "reproduced");

/** A try's own jobs end it within three hours, so it is over an hour before the crew's time. */
const TRY_LASTS = 3;

function moves(world: World, { bug }: Options): Move[] {
  const digest = BUGS[bug];
  const found: Move[] = [];
  const add = (name: string, to: World) => {
    if (to !== world) found.push({ name, to, begins: begun(world, to) });
  };
  const read = world.handoffs[0]?.index ?? null;
  const news = hasNews({
    index: read as Parameters<typeof hasNews>[0]["index"],
    entries: world.results,
    off: world.off ? "paused" : null,
    now: now(world),
  });
  add("hand-off", handOver(world, digest, "read"));
  add("hand-off that cannot read", handOver(world, digest, "unread"));
  // The lab runs one at a time, and a run may have read its hand-off just before a newer one came.
  const fresh = world.handoffs[0]?.at === now(world);
  if (world.trying === null && !world.off)
    for (const [i, handoff] of world.handoffs.slice(0, fresh ? 2 : 1).entries())
      add(`lab run on hand-off ${i}`, labRun(world, digest, handoff));
  if (world.trying !== null) {
    for (const status of ["reproduced", "not-reproduced"] as const)
      add(`try ends ${status}`, {
        ...world,
        trying: null,
        due: Math.min(world.due!, world.hour),
        results: [...world.results, result(world, status)],
      });
    add("try is lost", { ...world, trying: null });
  }
  add(world.off ? "lab on" : "lab off", { ...world, off: !world.off });
  for (const [i, handoff] of world.handoffs.entries())
    add(`round on hand-off ${i}`, round(world, handoff));
  if (!world.handoffs.length) add("round before any hand-off", round(world, undefined));
  const overran = world.trying !== null && world.hour - world.trying >= TRY_LASTS;
  if (!overran) add("an hour", { ...world, hour: world.hour + 1, missed: world.missed || news });
  return found;
}

/** The half-hourly look, the hand-off it starts for news, and the round the newest hand-off wakes. */
function settle(world: World, { bug }: Options): World {
  const news = hasNews({
    index: world.handoffs[0]!.index as Parameters<typeof hasNews>[0]["index"],
    entries: world.results,
    off: world.off ? "paused" : null,
    now: now(world),
  });
  const handed = news ? handOver(world, BUGS[bug], "read") : world;
  return handed.read ? handed : round(handed, handed.handoffs[0]);
}

/** What of a world the scripts can still tell apart: of a past event, that it was, not when. */
const keyOf = (world: World) => {
  const { hour, off, trying, due, ledger, results, handoffs, read, missed, answered, step } = world;
  return JSON.stringify([
    hour,
    handoffs[0]?.at === now(world),
    off,
    trying,
    due,
    ledger.length,
    results.map((entry) => entry.status),
    handoffs.map(({ index: { items, lab } }) => {
      const { tries, reproducedAt } = items[0]!;
      const turn = tries?.by === "github" ? [tries.startBy, tries.crewFrom] : tries?.by;
      return [turn, reproducedAt !== undefined, lab?.off ?? null];
    }),
    read,
    missed,
    handoffs.length ? answered !== null : answered,
    step,
  ]);
};

export type Found = { states: number; moves: number; problems: Map<string, string[]> };

/** Searches every order, and names each broken rule with the shortest order that breaks it. */
export function everyOrder(options: Options): Found {
  const first: World = {
    hour: 0,
    off: false,
    trying: null,
    ledger: [],
    results: [],
    due: null,
    handoffs: [],
    read: false,
    missed: false,
    answered: null,
    step: options.filed ? "filed" : null,
  };
  const from = new Map<string, { before: string | null; name: string }>([
    [keyOf(first), { before: null, name: "start" }],
  ]);
  const problems = new Map<string, string[]>();
  const wrong = (rule: string, key: string, last?: string) => {
    if (problems.has(rule)) return;
    const path = last ? [last] : [];
    for (let at: string | null = key; at !== null; at = from.get(at)!.before)
      path.unshift(from.get(at)!.name);
    problems.set(rule, path);
  };
  let tried = 0;
  const queue: World[] = [first];
  for (let i = 0; i < queue.length; i++) {
    const world = queue[i]!;
    const key = keyOf(world);
    const due = world.due !== null && world.hour >= world.due && world.trying === null;
    if (due && !reproduced(world) && settle(world, options).step !== "begun")
      wrong("a bug is left untried", key);
    for (const { name, to, begins } of moves(world, options)) {
      tried++;
      if (begins && to.trying !== null && to.step === "begun") wrong("both try at once", key, name);
      // Until the look finds a reproduction, or on a list a newer hand-off overtook, a round cannot know of it.
      if (begins && reproduced(world) && !world.missed && name !== "round on hand-off 1")
        wrong("a try begins on a bug GitHub reproduced", key, name);
      if (begins === "github" && options.bug !== "plain")
        wrong("GitHub tries a bug it cannot take", key, name);
      if (to.hour > options.hours) continue;
      const next = keyOf(to);
      if (from.has(next)) continue;
      from.set(next, { before: key, name });
      queue.push(to);
    }
  }
  return { states: queue.length, moves: tried, problems };
}
