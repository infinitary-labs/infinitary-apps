import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JudgedDocuments } from "./judgedDocuments";

/**
 * Intent, INF-25436: in Chrome and Edge "the address policy judges every
 * top-level page before it shows"; INF-25500: it "judges each frame's
 * document as it judges a page's", and a refused one's late files are
 * "offered to no task". Chrome is a stand-in that keeps its own order: each
 * address of a load is paused or only told of, and the answer is told before
 * the document is shown. Chrome itself is in
 * `chromeEngine.pageMoves.integration.test.ts`.
 */

const TOP = "top";
const FRAME = "frame";
const ADDRESSES = ["https://shop.example/", "https://bank.example/"];

/** One address of a load, and who answers it: Chrome itself when it has the page ready. */
type Turn = { url: string; by: "the site" | "its worker" | "Chrome" };
type Load = readonly Turn[];

const TURNS: Turn[] = ADDRESSES.flatMap((url) => [
  { url, by: "the site" },
  { url, by: "its worker" },
]);
const LOADS: Load[] = [
  ...TURNS.map((turn) => [turn]),
  ...ADDRESSES.map((url): Load => [{ url, by: "Chrome" }]),
  ...TURNS.flatMap((first) => TURNS.map((second) => [first, second])),
];

/** The load a page or a frame has under way: Chrome drops another of its address and kind. */
type Under = { url: string; kind: string };
const asks = (params: Record<string, unknown>): Under => ({
  url: String(params.url),
  kind: String(params.transitionType ?? "typed"),
});
const isLike = (one: Under | undefined, two: Under): boolean =>
  one?.url === two.url && one.kind === two.kind;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** How often a worker answers the host's own load, sent past every worker. */
const SLIPS = [0, 1, 2];

/** Lets every answer already given reach whoever waits for it. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};

function chrome(allowed: ReadonlySet<string>) {
  const judged: string[] = [];
  let shown = "nothing";
  let loads = 0;
  let bypass = false;
  let under: Under | undefined;
  let asked: Under | undefined;
  let sent = 0;
  let draws: (() => void) | undefined;
  let freed = 0;
  const tops = new JudgedDocuments(
    TOP,
    (url) => {
      judged.push(url);
      return allowed.has(url);
    },
    (async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "Network.setBypassServiceWorker") bypass = params.bypass === true;
      if (method === "Page.navigate") {
        sent += 1;
        if (!isLike(under, asks(params))) asked = asks(params);
      }
      if (method === "Runtime.evaluate") await new Promise<void>((done) => (draws = done));
      return {};
    }) as never,
    () => {
      freed += 1;
    },
  );
  /**
   * Chrome's own course of one load, then of the one the host asked for
   * meanwhile, which its worker can answer all the same, `slips` times.
   */
  const load = (course: Load, slips = 0, kind = "typed"): void => {
    const id = `load-${++loads}`;
    const past = bypass && (kind === "typed" || slips === 0);
    const told = { type: "Document", frameId: TOP, requestId: id };
    for (const [at, { url, by }] of course.entries()) {
      const last = at === course.length - 1;
      under = { url, kind };
      if (by === "Chrome") {
        if (tops.shows(TOP, id, url, false, undefined)) shown = url;
        break;
      }
      const answered = by === "its worker" && !past;
      if (!answered && !tops.request(TOP, id, url)) {
        if (tops.shows(TOP, id, url, true, undefined)) shown = `error at ${url}`;
        break;
      }
      if (last) {
        tops.onEvent("Network.responseReceived", { ...told, response: { url } }, undefined);
        if (tops.shows(TOP, id, url, false, undefined)) shown = url;
      } else
        tops.onEvent(
          "Network.requestWillBeSent",
          { ...told, redirectResponse: { url, fromServiceWorker: answered } },
          undefined,
        );
    }
    const next = asked;
    under = asked = undefined;
    const left = kind === "typed" ? slips : slips - 1;
    if (next) load([{ url: next.url, by: "its worker" }], left, next.kind);
  };
  return {
    load,
    tops,
    judged,
    shown: () => shown,
    bypass: () => bypass,
    sent: () => sent,
    freed: () => freed,
    draw: async () => {
      draws?.();
      await settled();
    },
  };
}

describe("the documents a Chrome page's top frame loads", () => {
  it("no refused one shows, each address is judged once, and the page rests at the first refused", async () => {
    const wrong: string[] = [];
    let ran = 0;
    for (let set = 0; set < 2 ** ADDRESSES.length; set++) {
      const allowed = new Set(ADDRESSES.filter((_, at) => set & (1 << at)));
      for (const [before, after, slips] of LOADS.flatMap((first) =>
        LOADS.flatMap((then) => SLIPS.map((each) => [first, then, each] as const)),
      )) {
        ran += 1;
        const page = chrome(allowed);
        let refused = "";
        for (const course of [before, after]) {
          const sent = page.sent();
          page.load(course, slips);
          const stop = course.findIndex(({ url }) => !allowed.has(url));
          const turns = stop < 0 ? course : course.slice(0, stop + 1);
          const asked = page.judged.splice(0);
          // A redirect to the address it left needs no second answer.
          const each = new Set(turns.map(({ url }) => url));
          if ([...new Set(asked)].join() !== [...each].join() || asked.length > turns.length)
            wrong.push(`${asked.join()} judged for ${[...each].join()}`);
          const rests = turns.at(-1)?.url ?? "";
          const reaches = stop < 0 ? rests : `error at ${rests}`;
          if (page.shown() !== reaches) wrong.push(`${page.shown()} for ${reaches}`);
          const gives = ADDRESSES.filter((url) => page.tops.givesFile(TOP, `${url}file`));
          if (page.tops.held && gives.length) wrong.push(`${gives.join()} gives while held`);
          // An address refused as it is asked for answers nothing.
          const answers = stop >= 0 && course[stop]?.by !== "the site";
          if (answers) refused = rests;
          const sends = page.sent() - sent;
          if (sends !== (answers ? 1 + slips : 0)) wrong.push(`${sends} sent for ${reaches}`);
          await page.draw();
          if (page.tops.held || page.bypass()) wrong.push(`held after ${reaches}`);
          for (const url of ADDRESSES)
            if (page.tops.givesFile(TOP, `${url}file`) === (url === refused))
              wrong.push(`${url} after ${reaches}`);
        }
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(4 * SLIPS.length * LOADS.length ** 2);
  });

  it("a command waits out a refused document, and one answered across it fails unless it is an input", async () => {
    const page = chrome(new Set());
    const { tops } = page;
    let answers = (): void => undefined;
    const slow = (): Promise<string> =>
      new Promise((done) => {
        answers = () => done("the document's words");
      });
    const read = tops
      .command("Runtime.evaluate", undefined, slow)
      .catch((error: Error) => error.message);
    const readAnswers = answers;
    const press = tops.command("Input.dispatchMouseEvent", undefined, slow);
    const pressAnswers = answers;
    page.load([{ url: "https://bank.example/", by: "its worker" }]);
    readAnswers();
    pressAnswers();
    expect(await read).toBe("the page moved on");
    expect(await press).toBe("the document's words");

    const sent: string[] = [];
    const later = tops.command("Runtime.evaluate", undefined, async () => sent.push("later"));
    await settled();
    expect(tops.held).toBe(true);
    expect(sent).toEqual([]);
    await page.draw();
    await later;
    expect(sent).toEqual(["later"]);
    expect(page.freed()).toBe(1);
  });

  it("a refused document's own site gives no file until the policy allows an address there", async () => {
    const [shop, bank] = ["https://shop.example/", "https://bank.example/"];
    const allowed = new Set([shop, `${bank}file`]);
    const page = chrome(allowed);
    const given = (): string[] =>
      [`${bank}file`, `blob:${bank}1`, `${shop}file`, `blob:${shop}1`, "data:,a"].filter((url) =>
        page.tops.givesFile(TOP, url),
      );
    page.load([{ url: bank, by: "its worker" }]);
    // The refused document asks for its own file, whose address is allowed.
    expect(page.tops.request(TOP, "its own file", `${bank}file`)).toBe(true);
    expect(given()).toEqual([]);
    await page.draw();
    const others = [`${shop}file`, `blob:${shop}1`, "data:,a"];
    expect(given()).toEqual(others);
    page.load([{ url: shop, by: "the site" }]);
    expect(given()).toEqual(others);
    allowed.add(bank);
    page.load([{ url: bank, by: "the site" }]);
    expect(given()).toEqual([`${bank}file`, `blob:${bank}1`, ...others]);
  });

  it("what a refused document moves itself on to stays held, and the wait ends with the page", async () => {
    const page = chrome(new Set());
    const { tops } = page;
    const shows = (load: string, url: string) => tops.shows(TOP, load, url, false, undefined);
    const told = { type: "Document", frameId: TOP, requestId: "a" };
    const response = { url: "https://bank.example/" };
    tops.onEvent("Network.responseReceived", { ...told, response }, undefined);
    expect(shows("a", "https://bank.example/")).toBe(false);
    expect(shows("written by it", "blob:https://bank.example/1")).toBe(false);
    expect(tops.held).toBe(true);
    expect(tops.tells("Runtime.consoleAPICalled", {}, undefined)).toBe(false);
    expect(tops.tells("Page.frameNavigated", {}, undefined)).toBe(true);
    const late = tops.ready().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await late).toBe("the page is at a refused address");
    // Once for each of the two: waiting alone sends nothing again.
    expect(page.sent()).toBe(2);
    const waits = tops.ready();
    tops.close();
    await waits;
  });

  it("loads get their workers back whatever comes up as the error draws", async () => {
    const page = chrome(new Set());
    page.load([{ url: "https://bank.example/", by: "its worker" }]);
    expect(page.tops.shows(TOP, "blank", "about:blank", false, undefined)).toBe(false);
    await page.draw();
    expect([page.tops.held, page.bypass()]).toEqual([false, false]);
  });
});

/** Where a frame's document runs: beside the one that holds it, or in a process, and so a session, of its own. */
type Home = "beside" | "its own";
/**
 * When Chrome asks for the host's own load: after it shows the document that
 * load leaves, or ahead of it. Showing that document can also take the session
 * Chrome holds for the error with it, and the load then never ends. Or a
 * worker answers the host's load all the same.
 */
const TIMES = ["after", "ahead", "undone", "answered"] as const;
type Time = (typeof TIMES)[number];
type Session = string | undefined;
type Params = Record<string, unknown>;

/** A page with one frame, held by the page or by another frame of it, as Chrome tells of the frame's loads. */
function framed(allowed: ReadonlySet<string>, holder: Session) {
  const judged: string[] = [];
  const wrong: string[] = [];
  const live = new Set<Session>([undefined, "sibling", ...(holder ? [holder] : [])]);
  const bypassed = new Set<Session>();
  const draws: (() => void)[] = [];
  let under: Under | undefined;
  let asked: Under | undefined;
  let sent = 0;
  let freed = 0;
  let count = 0;
  let rests = "nothing";
  /** The frame's session. */
  let at = holder;
  const documents = new JudgedDocuments(
    TOP,
    (url) => {
      judged.push(url);
      return allowed.has(url);
    },
    (async (method: string, params: Params = {}, to?: string) => {
      if (!live.has(to)) throw new Error("Session with given id not found.");
      if (method === "Network.setBypassServiceWorker") {
        if (params.bypass) bypassed.add(to);
        else bypassed.delete(to);
      }
      if (method === "Page.navigate" && params.frameId === FRAME) {
        sent += 1;
        if (!isLike(under, asks(params))) asked = asks(params);
      }
      if (method === "Runtime.evaluate") await new Promise<void>((done) => draws.push(done));
      return {};
    }) as never,
    () => {
      freed += 1;
    },
  );
  const tell = (method: string, params: Params, from: Session) =>
    documents.onEvent(method, params, from);
  const context = (frameId: string, from: Session): Params => {
    const id = ++count;
    tell("Runtime.executionContextCreated", { context: { id, auxData: { frameId } } }, from);
    return { executionContextId: id };
  };
  /** Whether a command reaches a session at once. */
  const reads = (to: Session): boolean => {
    let ran = false;
    const run = async () => {
      ran = true;
    };
    void documents.command("DOM.enable", to, run).catch(() => undefined);
    return ran;
  };
  const makes = (frameId: string, parentFrameId: string, from: Session) =>
    tell("Page.frameAttached", { frameId, parentFrameId }, from);
  const attached = (): string => {
    const sessionId = `own ${++count}`;
    const targetInfo = { type: "iframe", targetId: FRAME };
    live.add(sessionId);
    tell("Target.attachedToTarget", { sessionId, targetInfo }, holder);
    return sessionId;
  };
  const detached = (sessionId: string) => {
    live.delete(sessionId);
    bypassed.delete(sessionId);
    tell("Target.detachedFromTarget", { sessionId }, holder);
  };
  const attaches = (): boolean => {
    const sessionId = attached();
    const runs = documents.mayRun(FRAME);
    if (runs) {
      at = sessionId;
      tell("Page.frameDetached", { frameId: FRAME, reason: "swap" }, holder);
    } else detached(sessionId);
    return runs;
  };
  const commits = (loaderId: string, url: string, failed: boolean) => {
    const address = failed
      ? { url: "chrome-error://chromewebdata/", unreachableUrl: url }
      : { url };
    tell("Page.frameNavigated", { frame: { id: FRAME, loaderId, ...address } }, at);
  };
  const fails = (id: string, url: string) => {
    if (at === holder && !attaches()) wrong.push("the error is held");
    commits(id, url, true);
    rests = `error at ${url}`;
  };
  const page = context(TOP, undefined);
  /** A document's answer is let show: a refused one is held wherever it can be met. */
  const arrives = (home: Home, id: string, url: string) => {
    const refused = !allowed.has(url);
    if (home === "its own" && at === holder) {
      const runs = attaches();
      if (runs === refused) wrong.push(`${url} ${runs ? "runs" : "is held"}`);
      if (!runs) return;
    } else if (home === "beside" && at !== undefined && at !== holder) {
      detached(at);
      at = holder;
      makes(FRAME, holder ? "holder" : TOP, holder);
    }
    commits(id, url, false);
    const words = context(FRAME, at);
    rests = url;
    const met = {
      pages: [undefined, at].some(reads),
      pictures: documents.tells("Page.screencastFrame", {}, undefined),
      words: documents.tells("Runtime.consoleAPICalled", words, at),
      dialogs: documents.tells("Page.javascriptDialogOpening", { frameId: FRAME }, undefined),
      files: documents.givesFile(FRAME, `${url}file`),
    };
    for (const [what, is] of Object.entries(met))
      if (is === refused) wrong.push(`${what} of ${url}: ${is}`);
    const others =
      documents.tells("Runtime.consoleAPICalled", page, undefined) &&
      documents.givesFile(TOP, `${url}file`) &&
      reads("sibling");
    if (!others) wrong.push(`the page or another frame waits for ${url}`);
  };
  /** Chrome's course of one load, then of the host's own. */
  const load = (home: Home, course: Load, time: Time, kind = "typed"): void => {
    const id = `load-${++count}`;
    const from = at;
    const slips = time === "answered" && kind !== "typed";
    const past = bypassed.has(from) && !slips;
    const told = { type: "Document", frameId: FRAME, requestId: id };
    for (const [hop, { url, by }] of course.entries()) {
      under = { url, kind };
      const answered = by === "its worker" && !past;
      if (!answered && !documents.request(FRAME, id, url)) {
        fails(id, url);
        return;
      }
      const last = hop === course.length - 1;
      const begun = sent;
      if (last) tell("Network.responseReceived", { ...told, response: { url } }, from);
      else {
        const redirectResponse = { url, fromServiceWorker: answered };
        tell("Network.requestWillBeSent", { ...told, redirectResponse }, from);
      }
      let host = asked;
      asked = undefined;
      if (sent - begun !== (allowed.has(url) ? 0 : 1))
        wrong.push(`${sent - begun} sent for ${url}`);
      if (!host) {
        if (!allowed.has(url)) wrong.push(`${url} is left where it is`);
        if (last) arrives(home, id, url);
        continue;
      }
      const next = `load-${++count}`;
      // Only a frame that stays where it is can still show what its next load has left.
      const stays = last && (at === holder) === (home === "beside") && bypassed.has(at);
      const undone = stays && time === "undone" && at === holder;
      if (undone || (stays && time === "ahead")) {
        under = host;
        if (documents.request(FRAME, next, host.url)) wrong.push(`${host.url} goes on`);
        const held = undone ? attached() : undefined;
        arrives(home, id, url);
        if (!held) {
          fails(next, host.url);
          return;
        }
        detached(held);
        host = asked;
        asked = undefined;
        if (!host) {
          wrong.push(`${url} is left with no load`);
          return;
        }
      } else if (last) arrives(home, id, url);
      if (!bypassed.has(at)) wrong.push(`${host.url} goes to its worker`);
      load(home, [{ url: host.url, by: "its worker" }], slips ? "after" : time, host.kind);
      return;
    }
  };

  if (holder) {
    makes("holder", TOP, undefined);
    tell("Target.attachedToTarget", { sessionId: holder }, undefined);
  }
  makes(FRAME, holder ? "holder" : TOP, holder);
  return {
    documents,
    load,
    makes,
    reads,
    context,
    judged,
    wrong,
    bypassed,
    sent: () => sent,
    freed: () => freed,
    rests: () => rests,
    session: () => at,
    draw: async () => {
      while (draws.length > 0) {
        for (const drawn of draws.splice(0)) drawn();
        await settled();
      }
    },
  };
}

describe("the documents a Chrome page's frames load", () => {
  const COURSES = LOADS.filter((course) => course.every(({ by }) => by !== "Chrome"));
  const HOMES: Home[] = ["beside", "its own"];

  it("no refused one runs unheld, each address is judged once, and the frame rests at the first refused", async () => {
    const wrong: string[] = [];
    let ran = 0;
    for (let set = 0; set < 2 ** ADDRESSES.length; set++) {
      const allowed = new Set(ADDRESSES.filter((_, at) => set & (1 << at)));
      for (const holder of [undefined, "the holder's"])
        for (const time of TIMES)
          for (const homes of HOMES.flatMap((first) => HOMES.map((then) => [first, then] as const)))
            for (const before of TURNS)
              for (const after of COURSES) {
                ran += 1;
                const frame = framed(allowed, holder);
                let refused = "";
                for (const [nth, course] of [[before], after].entries()) {
                  frame.load(homes[nth] ?? "beside", course, time);
                  const stop = course.findIndex(({ url }) => !allowed.has(url));
                  const turns = stop < 0 ? course : course.slice(0, stop + 1);
                  const asked = frame.judged.splice(0);
                  const each = new Set(turns.map(({ url }) => url));
                  if (
                    [...new Set(asked)].join() !== [...each].join() ||
                    asked.length > turns.length
                  )
                    frame.wrong.push(`${asked.join()} judged for ${[...each].join()}`);
                  const end = turns.at(-1)?.url ?? "";
                  if (frame.rests() !== (stop < 0 ? end : `error at ${end}`))
                    frame.wrong.push(`${frame.rests()} for ${end}`);
                  if (stop >= 0 && course[stop]?.by === "its worker") refused = end;
                  await frame.draw();
                  if (frame.bypassed.size > 0 || ![undefined, frame.session()].every(frame.reads))
                    frame.wrong.push(`held after ${end}`);
                  for (const url of ADDRESSES)
                    if (frame.documents.givesFile(FRAME, `${url}file`) === (url === refused))
                      frame.wrong.push(`a file of ${url} after ${end}`);
                }
                const way = JSON.stringify({ holder, time, homes, before, after, set });
                wrong.push(...frame.wrong.map((what) => `${what} in ${way}`));
              }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(4 * 2 * TIMES.length * 4 * TURNS.length * COURSES.length);
  });

  it("the error's session sends no load again once the error is up", async () => {
    const frame = framed(new Set(), undefined);
    frame.load("beside", [{ url: "https://bank.example/", by: "its worker" }], "after");
    const sessionId = frame.session();
    expect(frame.rests()).toBe("error at https://bank.example/");
    expect(sessionId).toBeDefined();
    frame.documents.onEvent("Target.detachedFromTarget", { sessionId }, undefined);
    expect(frame.sent()).toBe(1);
  });

  it("what a refused document makes never runs, asks nobody and gives no file, even once it is gone", async () => {
    const bank = "https://bank.example/";
    for (const refused of [TOP, FRAME]) {
      const { documents, makes, judged, draw } = framed(
        new Set(["https://shop.example/"]),
        undefined,
      );
      const answer = {
        type: "Document",
        frameId: refused,
        requestId: "a",
        response: { url: bank },
      };
      documents.onEvent("Network.responseReceived", answer, undefined);
      makes("inside", refused, undefined);
      makes("deeper", "inside", undefined);
      documents.request(refused, "the host's", bank);
      documents.shows(refused, "the host's", bank, true, undefined);
      const may = () =>
        ["inside", "deeper"].flatMap((frame) => [
          documents.mayRun(frame),
          documents.request(frame, "its load", "https://shop.example/"),
          documents.givesFile(frame, "https://shop.example/file"),
        ]);
      expect(may()).not.toContain(true);
      await draw();
      expect(documents.held).toBe(false);
      expect(may()).not.toContain(true);
      expect(judged).toEqual([bank]);
      // What the next document makes is its own.
      documents.request(refused, "next", "https://shop.example/");
      documents.shows(refused, "next", "https://shop.example/", false, undefined);
      makes("later", refused, undefined);
      expect(documents.mayRun("later")).toBe(true);
      expect(documents.request("later", "its load", "https://shop.example/")).toBe(true);
    }
  });

  it("a hold ends with its frame or the page around it, and loads keep off workers until each frame is past", async () => {
    const url = "https://bank.example/";
    const { documents, makes, bypassed, reads, freed, draw, context } = framed(
      new Set(),
      undefined,
    );
    makes("other", TOP, undefined);
    for (const frameId of [FRAME, "other"]) {
      const answer = { type: "Document", frameId, requestId: frameId, response: { url } };
      documents.onEvent("Network.responseReceived", answer, undefined);
    }
    // A command its frame was held during fails; who said it is unknown, so it is not told.
    expect(documents.tells("Runtime.consoleAPICalled", { executionContextId: 99 }, undefined)).toBe(
      false,
    );
    expect(documents.tells("Log.entryAdded", {}, undefined)).toBe(false);
    const asks = { frameId: FRAME, type: "Image" };
    expect(documents.tells("Network.requestWillBeSent", asks, undefined)).toBe(false);
    const loads = { frameId: FRAME, type: "Document" };
    expect(documents.tells("Network.requestWillBeSent", loads, undefined)).toBe(true);
    expect(documents.givesFile(FRAME, "https://shop.example/file")).toBe(false);

    expect(documents.request(FRAME, "the host's", url)).toBe(false);
    expect(bypassed.has(undefined)).toBe(true);
    expect(documents.request("other", "the host's", url)).toBe(false);
    expect(bypassed.has(undefined)).toBe(false);

    documents.onEvent("Page.frameDetached", { frameId: "other", reason: "remove" }, undefined);
    await draw();
    expect([reads(undefined), freed()]).toEqual([false, 0]);
    documents.request(TOP, "next page", "https://shop.example/");
    documents.shows(TOP, "next page", "https://shop.example/", false, undefined);
    await draw();
    expect([reads(undefined), freed()]).toEqual([true, 1]);
    const later = context(TOP, undefined);
    expect(documents.tells("Runtime.consoleAPICalled", later, undefined)).toBe(true);
  });
});
