import type { DeviceView } from "@shared/devices";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickFrom, seededRandom } from "../../../../../tests/helpers/seededRandom";
import { ComputerOrbits, HOME_COMPUTER } from "./computers";
import { type Layer, paintFrame } from "./crewCanvas";
import { cloudGroupOf } from "./crewGroups";
import type { CrewMoveSaid } from "./crewMoves";
import { unitToward } from "./crewMoveWires";
import type { CrewColors } from "./crewmate";
import type { OrbitFrame } from "./orbit";

// The approved plan for a task that moves between computers names two rules
// for every order of events (docs/crew-orbits.md, "A task that moves between
// computers"). The real stage runs over made-up histories of asks, crossings,
// landings, failures, cancels, lost connections and changes of grouping.

const device = (id: string, inReach = true): DeviceView => ({
  id,
  kind: "work",
  name: `Computer ${id}`,
  pairedAt: 1,
  inReach,
});

/** Where a crewmate's record says it works, as the board names it, and its move. */
type Record = { at: string; move: CrewMoveSaid | null; since: number };
const HOME = "this-mac";
const CLOUDS = ["cloud:e2b", "cloud:agent37"];
/** A provider only a newer app knows sits at home and draws no move. */
const groupOf = (end: string): string =>
  end === HOME
    ? HOME_COMPUTER
    : end.startsWith("cloud:")
      ? (cloudGroupOf(end.slice(6)) ?? HOME_COMPUTER)
      : end;

const SEED = 25124;
const CASES = 240;
const STEPS = 60;
/** Longer than any way home a move takes. */
const SETTLED_MS = 6_000;
/** A started crewmate's first spark takes this long at most to reach a far group. */
const START_MS = 4_000;

class History {
  now = 1_000;
  readonly model: ComputerOrbits;
  readonly crew = new Map<string, Record>();
  readonly away = new Set<string>();
  grouping: "computer" | "project" | "none" = "computer";
  readonly computers: string[];
  private born = 0;

  constructor(
    private readonly random: () => number,
    private readonly still: boolean,
  ) {
    this.model = new ComputerOrbits(this.now, random);
    const count = pickFrom(random, [1, 2, 4, 8]);
    this.computers = Array.from({ length: count }, (_, i) => `d${i}`);
    this.configure();
    for (let i = 0; i < pickFrom(random, [1, 3, 9]); i++) this.start();
  }

  configure(): void {
    this.model.configure(
      this.computers.map((id) => device(id, !this.away.has(id))),
      "Home",
    );
  }

  place(id: string): void {
    const { at, move } = this.crew.get(id) as Record;
    const cloud = at.startsWith("cloud:");
    this.model.setPlacement(id, at === HOME || cloud ? null : at, cloud ? at.slice(6) : null);
    this.model.setMove(id, move);
  }

  start(): void {
    const id = `t${this.born++}`;
    this.crew.set(id, { at: this.somewhere(), move: null, since: this.now });
    this.place(id);
    this.model.spawn(id, this.random() < 0.6 ? "working" : "idle", this.now, this.random() < 0.5);
  }

  somewhere(): string {
    return pickFrom(this.random, [HOME, ...CLOUDS, "cloud:unheard-of", ...this.computers]);
  }

  /** One thing that can happen to one crewmate, or to the stage. */
  happen(): string {
    const ids = [...this.crew.keys()];
    const roll = this.random();
    if (roll < 0.06 || ids.length === 0) {
      this.start();
      return "start";
    }
    const id = pickFrom(this.random, ids);
    const held = this.crew.get(id) as Record;
    if (roll < 0.11) {
      this.crew.delete(id);
      this.model.leave(id, this.random() < 0.5 ? "home" : "away", this.now);
      return `${id} leaves`;
    }
    if (roll < 0.16) {
      const away = pickFrom(this.random, this.computers);
      if (!this.away.delete(away)) this.away.add(away);
      this.configure();
      return `${away} reach`;
    }
    if (roll < 0.21) {
      this.grouping = pickFrom(this.random, ["computer", "computer", "project", "none"] as const);
      this.model.setGrouping(
        this.grouping === "computer"
          ? null
          : ({
              grouping: this.grouping,
              projects: [
                { id: "p0", name: "P0" },
                { id: "p1", name: "P1" },
              ],
              projectOf: (task: string) => `p${Number(task.slice(1)) % 2}`,
              focus: null,
            } as never),
      );
      return `group by ${this.grouping}`;
    }
    if (roll < 0.25) {
      this.model.setPage(Math.floor(this.random() * 3));
      return "page";
    }
    if (roll < 0.3) {
      this.model.setStatus(id, this.random() < 0.5 ? "working" : "idle");
      return `${id} status`;
    }
    if (!held.move || roll < 0.36) {
      const to = this.somewhere();
      held.move =
        to === held.at
          ? null
          : { from: held.at, to, state: this.random() < 0.7 ? "waiting" : "moving" };
    } else if (held.move.state === "waiting" && roll < 0.7)
      held.move = { ...held.move, state: "moving" };
    else {
      // It lands, or stays where it was: failed, called off or its computer lost.
      if (this.random() < 0.6) held.at = held.move.to;
      held.move = null;
    }
    this.place(id);
    return `${id} ${JSON.stringify(held)}`;
  }

  frame(ms: number): OrbitFrame {
    this.now += ms;
    return this.model.update(this.now, this.still);
  }
}

/** What in a frame breaks the first rule: one of each crewmate, whole only where its record names. */
function wrongIn(history: History, frame: OrbitFrame): string[] {
  const wrong: string[] = [];
  const halves = new Map((frame.moves ?? []).map((move) => [move.id, move]));
  if (halves.size !== (frame.moves ?? []).length) wrong.push("one crewmate crosses twice");
  const seen = new Map<string, number>();
  for (const c of frame.crew) {
    if (c.phase === "leaving") continue;
    seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
    const record = history.crew.get(c.id);
    if (!record) wrong.push(`${c.id} is no crewmate`);
    if (Boolean(c.crossing) !== halves.has(c.id)) wrong.push(`${c.id} is both whole and halved`);
    const group = groupOf(record?.at ?? "");
    if (!c.crossing && history.grouping === "computer" && c.computerId && c.computerId !== group)
      wrong.push(`${c.id} is whole in ${c.computerId}, not ${group}`);
  }
  for (const [id, times] of seen) if (times > 1) wrong.push(`${id} is drawn ${times} times`);
  for (const id of halves.keys()) if (!seen.has(id)) wrong.push(`${id} crosses, unseated`);
  // With every group on one page nobody is missing, once its start has flown in.
  if (history.computers.length < 4)
    for (const [id, { since }] of history.crew)
      if (!seen.has(id) && history.now - since > START_MS) wrong.push(`${id} is not drawn`);
  return wrong;
}

/** What a frame still shows of moves, once every one has ended. */
function leftIn(history: History, frame: OrbitFrame): string[] {
  const left = [
    ...(frame.moves ?? []).map((move) => `${move.id}'s wires`),
    ...frame.crew.flatMap((c) => (c.hop ? [`${c.id}'s hops`] : [])),
    ...frame.crew.flatMap((c) => (c.crossing ? [`${c.id} halved`] : [])),
    ...frame.crew.flatMap((c) => (history.crew.has(c.id) ? [] : [`a seat for ${c.id}`])),
  ];
  const present = history.model.present();
  for (const id of present) if (!history.crew.has(id)) left.push(`${id} is present`);
  if (history.grouping === "computer") {
    const crewed = new Set([...history.crew.values()].map(({ at }) => groupOf(at)));
    for (const cloud of CLOUDS)
      if (
        !crewed.has(groupOf(cloud)) &&
        history.model.clusters().some((c) => c.id === groupOf(cloud))
      )
        left.push(`${cloud}'s name`);
  }
  return left;
}

/** The group names on screen, read again only when the stage says it changed, as the window does. */
function readNames(model: ComputerOrbits, was: { version: number; ids: string }) {
  if (was.version === model.version) return was;
  return { ids: namesOf(model), version: model.version };
}

const namesOf = (model: ComputerOrbits) =>
  model
    .labeled()
    .map(({ id }) => id)
    .join();

const namesLeftBehind = (model: ComputerOrbits, shown: string): string[] =>
  shown === namesOf(model) ? [] : [`the names say "${shown}", not "${namesOf(model)}"`];

describe("a task's move between computers, over made-up histories", () => {
  it("draws each crewmate once, whole only where its record names, and leaves nothing of a move that ended", () => {
    const random = seededRandom(SEED);
    const wrong: string[] = [];
    const seen = { waiting: 0, crossing: 0, together: 0 };
    for (let k = 0; k < CASES && wrong.length === 0; k++) {
      const history = new History(random, random() < 0.2);
      const told: string[] = [];
      let named = { version: -1, ids: "" };
      const check = (found: string[]) => {
        if (found.length > 0) wrong.push(`case ${k}: ${found.join("; ")} after ${told.slice(-6)}`);
      };
      for (let s = 0; s < STEPS && wrong.length === 0; s++) {
        told.push(history.happen());
        named = readNames(history.model, named);
        for (const ms of [16, pickFrom(random, [16, 90, 400, 1_600])]) {
          const frame = history.frame(ms);
          check(wrongIn(history, frame));
          named = readNames(history.model, named);
          check(namesLeftBehind(history.model, named.ids));
          if (frame.crew.some((c) => c.hop)) seen.waiting++;
          if (frame.moves) seen.crossing++;
          if ((frame.moves?.length ?? 0) > 1) seen.together++;
        }
      }
      // Every move ends one way or the other.
      for (const [id, record] of history.crew) {
        if (!record.move) continue;
        if (random() < 0.5) record.at = record.move.to;
        record.move = null;
        history.place(id);
      }
      for (let ms = 0; ms < SETTLED_MS; ms += 200) check(wrongIn(history, history.frame(200)));
      const last = history.frame(16);
      check([...wrongIn(history, last), ...leftIn(history, last)]);
    }
    expect(wrong).toEqual([]);
    // The histories reached what the rules are about.
    expect(Math.min(seen.waiting, seen.crossing, seen.together)).toBeGreaterThan(200);
  });
});

// INF-25124: a waiting task's wires hop toward the computer it will move to, which may have no group on the stage yet.
it.each([
  ["right", "d0", null],
  ["left", "d1", "d0"],
])("hops toward where a computer with no crew yet opens, on the %s", (side, to, crewed) => {
  const model = new ComputerOrbits(0);
  model.configure([device("d0", true), device("d1", true)], "Home");
  model.setPlacement("other", crewed);
  model.spawn("other", "idle", 0, true);
  model.setPlacement("mover", null);
  model.spawn("mover", "working", 0, true);
  model.setMove("mover", { from: HOME, to, state: "waiting" });
  const mover = model.update(3_000, true).crew.find((c) => c.id === "mover");
  model.setMove("mover", { from: HOME, to, state: "moving" });
  model.update(3_000, true);
  const opened = model.clusters().find((c) => c.id === to);
  if (!mover?.hop || !opened) throw new Error("The move is not drawn");
  const way = unitToward(mover, opened);
  expect(Math.sign(opened.x)).toBe(side === "right" ? 1 : -1);
  expect(mover.hop.ux).toBeCloseTo(way.x, 6);
  expect(mover.hop.uy).toBeCloseTo(way.y, 6);
});

const COLORS: CrewColors = {
  accent: [127, 220, 255],
  hot: [255, 162, 87],
  quiet: [148, 156, 168],
  bg: [5, 7, 13],
  boost: 1.15,
};

/** A layer that counts the steps drawn on it. */
function countingLayer(count: { steps: number }): Layer {
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy({} as { [key: string]: unknown }, {
    get: (held, key: string) =>
      held[key] ??
      ((..._: unknown[]) => {
        if (key === "stroke" || key === "fill" || key === "drawImage" || key === "fillRect")
          count.steps++;
        return gradient;
      }),
  });
  return { canvas: {} as HTMLCanvasElement, ctx: ctx as unknown as CanvasRenderingContext2D };
}

describe("what a move adds to drawing", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Steps over one whole round of the crossing, 16 crew on two computers, `moving` of them in `state`. */
  function steps(moving: number, state: "waiting" | "moving"): number {
    const model = new ComputerOrbits(0, seededRandom(SEED));
    model.configure([device("peer")], "Home");
    for (let i = 0; i < 16; i++) {
      model.setPlacement(`t${i}`, i % 2 ? "peer" : null);
      if (i % 2 === 0 && i / 2 < moving)
        model.setMove(`t${i}`, { from: HOME, to: "peer", state }, true);
      model.spawn(`t${i}`, "working", 0, true);
    }
    model.settleBootRoster(0);
    const count = { steps: 0 };
    for (let now = 50; now <= 8_600; now += 50)
      paintFrame(
        countingLayer(count),
        countingLayer(count),
        { width: 1200, height: 800 },
        model.update(now),
        COLORS,
        now,
        null,
        null,
        null,
        null,
      );
    return count.steps / (8_600 / 50);
  }

  it("adds nothing while tasks wait, and at most three steps a frame for each that crosses", () => {
    const plain = steps(0, "waiting");
    expect(steps(1, "waiting")).toBe(plain);
    expect(steps(8, "waiting")).toBe(plain);
    expect(steps(1, "moving") - plain).toBeLessThanOrEqual(3);
    expect(steps(8, "moving") - plain).toBeLessThanOrEqual(8 * 3);
  });
});
