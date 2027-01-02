import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { describe, expect, it } from "vitest";
import { PageMoves } from "./pageMoves";

/**
 * Intent, INF-25436: in the built-in engine "the address policy judges every
 * top-level page before it shows"; INF-25500: it "judges each frame's
 * document as it judges a page's". The page is a stand-in that keeps the
 * engine's rules: a load reads whether it goes past service workers once its
 * start was told and keeps that to its end, a load a listener ends leaves the
 * page or the frame where it was, and a frame in a process of its own has a
 * session of its own, which takes no such word before its network domain is
 * on. The engine itself is in `tests/e2e/task-browser-page-moves.spec.ts`.
 */

const ADDRESSES = ["https://shop.example/", "https://bank.example/#part", "http://127.0.0.1:4000/"];

/** One load: where it starts, then where each answer sends it on to. */
type Load = readonly string[];
/** Where a load goes: the page, or a frame, by its number and the session of its own it may have. */
type Place = { name: string; node?: number; session?: string };
const PAGE: Place = { name: "page" };
const FRAMES: Place[] = [
  { name: "frame", node: 2 },
  { name: "other frame", node: 3 },
  { name: "frame of its own", node: 4, session: "a" },
  { name: "other frame of its own", node: 5, session: "b" },
];
/** Who asks for a frame's load: a document, the browser itself, or one gone before the load started. */
type Asker = "a document" | "the browser" | "gone";
const SITE = "https://site.example";

type Under = { place: Place; url: string; pastWorkers: boolean; over: boolean };

function page(allowed: ReadonlySet<string>, asker: Asker = "a document") {
  const judged: string[] = [];
  const shown: string[] = [];
  const refusedAt: string[] = [];
  const started: { place: Place; url: string }[] = [];
  const hearing = new Set<string | undefined>([undefined]);
  const past = new Set<string | undefined>();
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    loadURL: async (url: string) => {
      started.push({ place: PAGE, url });
    },
    debugger: Object.assign(new EventEmitter(), {
      sendCommand: async (method: string, params: Record<string, unknown>, session?: string) => {
        if (method === "Network.enable") hearing.add(session);
        if (method === "Network.disable") {
          hearing.delete(session);
          past.delete(session);
        }
        if (method === "Network.setBypassServiceWorker") {
          if (!hearing.has(session)) throw new Error("Network domain is not enabled");
          if (params.bypass) past.add(session);
          else past.delete(session);
        }
        const place = FRAMES.find(({ name }) => name === params.frameId);
        if (method === "Page.navigate" && place) started.push({ place, url: String(params.url) });
      },
    }),
  });
  const judge = (url: string, frame: boolean, by?: string): boolean => {
    judged.push(url);
    if (frame && by !== (asker === "the browser" ? undefined : SITE)) judged.push(`asked by ${by}`);
    return allowed.has(url);
  };
  const moves = new PageMoves(contents as unknown as WebContents, (url, by) =>
    judge(url, by !== undefined, by?.initiatorOrigin),
  );
  for (const { session, name } of FRAMES)
    if (session) {
      const params = { sessionId: session, targetInfo: { type: "iframe", targetId: name } };
      contents.debugger.emit("message", {}, "Target.attachedToTarget", params);
    }
  const eventOf = ({ node }: Place, url: string, byHost = false) => ({
    isMainFrame: node === undefined,
    url,
    frame: node === undefined ? null : { frameTreeNodeId: node },
    get initiator() {
      if (node === undefined || byHost || asker === "the browser") return undefined;
      if (asker === "gone") throw new Error("Render frame was disposed");
      return { origin: SITE };
    },
  });
  const starts = (place: Place, url: string, byHost = false): Under => {
    const told = { frameId: place.name, url };
    contents.debugger.emit("message", {}, "Page.frameStartedNavigating", told);
    contents.emit("did-start-navigation", eventOf(place, url, byHost));
    return { place, url, pastWorkers: past.has(place.session), over: false };
  };
  /** Its request at the address it is at. */
  const asks = (load: Under): void => {
    const { place, url, pastWorkers } = load;
    const details = {
      url,
      resourceType: place.node === undefined ? ("mainFrame" as const) : ("subFrame" as const),
      frame: { frameTreeNodeId: place.node } as never,
      ...(asker === "the browser" ? {} : { initiatorOrigin: SITE }),
    };
    const answer = moves.answerFor(details);
    // An engine may name the request without the fragment the load has.
    const whole = moves.answerFor({ ...details, url: url.replace("#part", "") });
    if (whole !== answer) judged.push("the fragment counts");
    const goesOn = answer ?? judge(url, place.node !== undefined, details.initiatorOrigin);
    if (pastWorkers && !goesOn) {
      refusedAt.push(url);
      load.over = true;
    }
  };
  const sentOn = (load: Under, url: string): void => {
    const preventDefault = () => {
      load.over = true;
    };
    contents.emit("will-redirect", Object.assign(eventOf(load.place, url), { preventDefault }));
    load.url = url;
  };
  const shows = (load: Under): void => {
    shown.push(load.url);
    load.over = true;
    if (load.place === PAGE) contents.emit("did-navigate");
  };
  /** One load's turns, each a step other loads can come between. */
  const steps = (place: Place, course: Load): ((of: { load?: Under }) => void)[] => [
    (of) => {
      of.load = starts(place, course[0] ?? "");
      asks(of.load);
    },
    ...course.slice(1).map((url) => ({ load }: { load?: Under }) => {
      if (!load || load.over) return;
      sentOn(load, url);
      if (!load.over) asks(load);
    }),
    ({ load }) => {
      if (load && !load.over) shows(load);
    },
  ];
  /** The loads the host starts of its own after the ones it ended. */
  const hosts = async (): Promise<void> => {
    await new Promise(setImmediate);
    for (const { place, url } of started.splice(0)) {
      const load = starts(place, url, true);
      asks(load);
      if (!load.over) shows(load);
    }
  };
  const load = async (course: Load, place: Place = PAGE): Promise<void> => {
    const of = {};
    for (const step of steps(place, course)) step(of);
    await hosts();
  };
  const stops = () => contents.emit("did-stop-loading");
  return { load, steps, starts, stops, hosts, moves, judged, shown, refusedAt, past };
}

/** Every load of up to `turns` of some addresses. */
function loads(addresses: readonly string[], turns: number): Load[] {
  const shorter = turns > 1 ? loads(addresses, turns - 1) : [];
  const longest = shorter.filter((load) => load.length === turns - 1);
  const longer = turns > 1 ? longest : [[]];
  return [...shorter, ...longer.flatMap((load) => addresses.map((url) => [...load, url]))];
}

/** What the rule expects of some loads: each address a load turns to, and where it ends. */
function expected(courses: readonly Load[], allowed: ReadonlySet<string>) {
  const ends = { judged: [] as string[], shown: [] as string[], refused: [] as string[] };
  for (const course of courses) {
    const stop = course.findIndex((url) => !allowed.has(url));
    ends.judged.push(...(stop < 0 ? course : course.slice(0, stop + 1)));
    if (stop < 0) ends.shown.push(course.at(-1) ?? "");
    else ends.refused.push(course[stop] ?? "");
  }
  return ends;
}

/** Every set of allowed addresses. */
const policies = (addresses: readonly string[]): Set<string>[] =>
  Array.from(
    { length: 2 ** addresses.length },
    (_, set) => new Set(addresses.filter((_, at) => set & (1 << at))),
  );

describe("where a page's loads go", () => {
  it("no refused address shows, each one a load turns to is judged once, and the load ends at the first refused", async () => {
    const wrong: string[] = [];
    const courses = loads(ADDRESSES, 3);
    let ran = 0;
    for (const allowed of policies(ADDRESSES))
      for (const before of courses)
        for (const after of courses) {
          ran += 1;
          const { load, moves, judged, shown, refusedAt } = page(allowed);
          await load(before);
          await load(after);
          const got = JSON.stringify({ judged, shown, refused: refusedAt });
          if (got !== JSON.stringify(expected([before, after], allowed)) || moves.betweenLoads)
            wrong.push(`${before.join(" > ")} then ${after.join(" > ")}: ${got}`);
        }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(8 * 39 * 39);
  });

  it("a frame's are judged the same way, whoever asks for them, and only its refused load keeps off workers", async () => {
    const wrong: string[] = [];
    const courses = loads(ADDRESSES, 2);
    // One in the page's process, and one in a process of its own.
    const places = FRAMES.filter(({ name }) => !name.startsWith("other"));
    let ran = 0;
    for (const asker of ["a document", "the browser", "gone"] as const)
      for (const allowed of policies(ADDRESSES))
        for (const place of places)
          for (const before of courses)
            for (const after of courses) {
              ran += 1;
              const { load, judged, shown, refusedAt, past } = page(allowed, asker);
              await load(before, place);
              if (past.size > 0) wrong.push(`${[...past]} keeps off workers`);
              await load(after, place);
              const got = JSON.stringify({ judged, shown, refused: refusedAt });
              if (got !== JSON.stringify(expected([before, after], allowed)))
                wrong.push(
                  `${place.name}, asked by ${asker}: ${before.join(" > ")} then ${after.join(" > ")}: ${got}`,
                );
            }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(3 * 8 * 2 * 12 * 12);
  });

  it("no refused address shows in any order of two frames' loads", async () => {
    const wrong: string[] = [];
    const two = ADDRESSES.slice(0, 2);
    const courses = loads(two, 2);
    let ran = 0;
    for (const allowed of policies(two))
      for (const [nth, one] of FRAMES.entries())
        for (const other of FRAMES.slice(nth + 1))
          for (const first of courses)
            for (const second of courses)
              for (const order of orders(first.length + 1, second.length + 1)) {
                ran += 1;
                const { steps, hosts, judged, shown, refusedAt, past } = page(allowed);
                const each = [steps(one, first), steps(other, second)];
                const of = [{}, {}];
                for (const at of order) each[at]?.shift()?.(of[at] ?? {});
                await hosts();
                const ends = expected([first, second], allowed);
                const same = (got: string[], rule: string[]) =>
                  [...got].sort().join() === [...rule].sort().join();
                if (
                  !same(judged, ends.judged) ||
                  !same(shown, ends.shown) ||
                  !same(refusedAt, ends.refused) ||
                  past.size > 0
                )
                  wrong.push(
                    `${one.name} ${first.join(" > ")}, ${other.name} ${second.join(" > ")} in ${order.join("")}: ` +
                      JSON.stringify({ judged, shown, refusedAt, past: [...past] }),
                  );
              }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(4 * 6 * (4 * 6 + 2 * 2 * 4 * 10 + 16 * 20));
  });

  it("a frame's load keeps workers off for an unguarded page, and no longer than itself otherwise", async () => {
    const [refused = ""] = ADDRESSES;
    // The page's own session and each one a frame has.
    const every = 1 + FRAMES.filter(({ session }) => session).length;
    for (const place of FRAMES) {
      const { load, starts, stops, moves, past } = page(new Set());
      moves.pastWorkers("unguarded", true);
      await load([refused], place);
      expect(past.size).toBe(every);
      moves.pastWorkers("unguarded", false);
      expect(past.size).toBe(0);
      // One that ends before its request.
      starts(place, refused);
      expect(past.size).toBe(every);
      stops();
      expect(past.size).toBe(0);
    }
  });
});

/** Every order of two loads' steps, each named by the load whose turn it is. */
function* orders(first: number, second: number): Generator<number[]> {
  if (first + second === 0) yield [];
  if (first > 0) for (const rest of orders(first - 1, second)) yield [0, ...rest];
  if (second > 0) for (const rest of orders(first, second - 1)) yield [1, ...rest];
}
