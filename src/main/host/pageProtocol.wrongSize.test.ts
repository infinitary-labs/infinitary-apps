import type { HostBrowserFrame, HostPageEvents } from "@core/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChromePage, type ChromePageInput, driveChromePage } from "./chrome/chromePage";
import {
  AskGrants,
  layOut,
  type ProtocolPage,
  protocolMessage,
  protocolState,
  screencast,
} from "./pageProtocol";
import { takeSize } from "./pageResize";

/**
 * A watched page's picture ends at the page's own size. Intent: the bug behind
 * outside request #1382's phone browser check, where a page laid out for the
 * phone went on being shown at its old size. The order of the pictures is one
 * real Chrome sent on hosted Linux for a page resized while it loaded: the new
 * size, then 4 ms later the old one, and nothing more.
 */
const OLD = { width: 1280, height: 800 };
const ROOM = { width: 320, height: 372 };

type Size = typeof OLD;

/** The start of a JPEG drawn at this size, as far as its own frame header. */
const jpegOf = ({ width, height }: Size): string => {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  head.writeUInt16BE(height, 7);
  head.writeUInt16BE(width, 9);
  return head.toString("base64");
};
const jpegHead = Buffer.from(jpegOf(OLD), "base64").length;

/** A page whose browser takes each command as `take` says and answers nothing. */
function browserPage(
  take: (method: string, params: Record<string, unknown>) => Promise<void>,
): ProtocolPage {
  return {
    sendTo: async <T>(method: string, params: Record<string, unknown> = {}) => {
      await take(method, params);
      return {} as T;
    },
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(),
    alive: () => true,
    url: () => "https://shop.example/",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
  };
}

/** A page just resized to `ROOM`, whose stream sends one picture of `drawnAt` each time it starts. */
function resizedPage(drawnAt: Size) {
  const watched: Size[] = [];
  const pictures: string[] = [];
  let starts = 0;
  const frame = (size: Size, drawn = size): void => {
    protocolMessage(page, state, "Page.screencastFrame", {
      data: jpegOf(drawn),
      sessionId: 1,
      metadata: { deviceWidth: size.width, deviceHeight: size.height },
    });
  };
  const page = browserPage(async (method) => {
    if (method !== "Page.startScreencast") return;
    starts += 1;
    frame(drawnAt);
  });
  const state = protocolState(page, ROOM);
  state.watcher = ({ width, height, data }) => {
    watched.push({ width, height });
    pictures.push(data);
  };
  return { frame, watched, pictures, starts: () => starts };
}

const named = ({ width, height }: Size): string => `${width}x${height}`;

/** A page fitted into a room, as Chrome fits it: its shape kept, never cut. */
function fitted(page: Size, room: Size): Size {
  const scale = Math.min(room.width / page.width, room.height / page.height);
  return { width: Math.round(page.width * scale), height: Math.round(page.height * scale) };
}

/**
 * A browser whose page draws `drawMs` after it takes each size, and whose
 * pictures take `encodeMs` each in turn. As Chrome does, it refuses a second
 * stream while one runs and sends no picture past three not acknowledged.
 */
function drawingBrowser(
  size: Size,
  drawMs: number,
  encodeMs: number[],
  tell: (picture: Record<string, unknown>) => void,
) {
  let laidOut = size;
  let drawn = size;
  let cut = false;
  let room: Size | undefined;
  let stream = 0;
  let unheard = 0;
  let taken = 0;
  let given = 0;
  let drew = 0;
  const waits: { for: number; done: () => void }[] = [];
  const paint = (): void => {
    if (!room || unheard === 3) return;
    unheard += 1;
    const says = laidOut;
    const within = fitted(laidOut, {
      width: Math.min(room.width, laidOut.width),
      height: Math.min(room.height, laidOut.height),
    });
    const picture = Buffer.concat([
      Buffer.from(jpegOf(cut ? within : fitted(drawn, within)), "base64"),
      Buffer.from(named(drawn)),
    ]);
    const sessionId = stream;
    setTimeout(
      () =>
        tell({
          data: picture.toString("base64"),
          sessionId,
          metadata: { deviceWidth: says.width, deviceHeight: says.height },
        }),
      encodeMs[taken++ % encodeMs.length],
    );
  };
  const layOutAt = (next: Size): void => {
    const nth = ++given;
    laidOut = next;
    paint();
    setTimeout(() => {
      drew = nth;
      drawn = next;
      if (nth === given) cut = false;
      paint();
      for (const wait of waits) if (wait.for <= nth) wait.done();
    }, drawMs);
  };
  return {
    paint,
    /** Another document takes the page's place, at its size. */
    renew: () => layOutAt(laidOut),
    sizeWindow: (next: Size): void => {
      laidOut = next;
      cut = true;
      paint();
    },
    take: async (method: string, params: Record<string, unknown>): Promise<void> => {
      if (method === "Page.startScreencast") {
        if (room) throw new Error("Screencast is already active");
        room = { width: Number(params.maxWidth), height: Number(params.maxHeight) };
        stream += 1;
        unheard = 0;
        paint();
      }
      if (method === "Page.stopScreencast") room = undefined;
      if (method === "Page.screencastFrameAck" && params.sessionId === stream) unheard -= 1;
      if (method === "Emulation.setDeviceMetricsOverride")
        layOutAt({ width: Number(params.width), height: Number(params.height) });
      if (String(params.expression).includes("requestAnimationFrame") && drew < given)
        await new Promise<void>((done) => waits.push({ for: given, done }));
    },
  };
}

/** What each picture a watcher got says, and the size the page had as it drew what it shows. */
function watched() {
  const shown: { says: string; shows: string }[] = [];
  const watcher = (frame: HostBrowserFrame): void => {
    shown.push({
      says: named(frame),
      shows: Buffer.from(frame.data, "base64").subarray(jpegHead).toString(),
    });
  };
  return { shown, watcher };
}

/** A watched page in that browser. */
function drawingPage(size: Size, drawMs: number, encodeMs: number[]) {
  const browser = drawingBrowser(size, drawMs, encodeMs, (picture) => {
    protocolMessage(page, state, "Page.screencastFrame", picture);
  });
  const page = browserPage(browser.take);
  const state = protocolState(page, size);
  const { shown, watcher } = watched();
  state.watcher = watcher;
  const send = <T>(method: string, params?: Record<string, unknown>) =>
    page.sendTo<T>(method, params);
  screencast(send, state);
  return {
    shown,
    resize: (next: Size, window: boolean) =>
      takeSize(send, state, next, () => {
        if (window) browser.sizeWindow(next);
        return layOut(send, state);
      }),
  };
}

/** A watched page of the Chrome engine in that browser, which a site's worker takes to a refused address. */
async function refusedPage(size: Size, drawMs: number, encodeMs: number[]) {
  const REFUSED = "https://refused.example/";
  const tell = (method: string, params: Record<string, unknown>): void =>
    chrome?.message(method, params, "session");
  const browser = drawingBrowser(size, drawMs, encodeMs, (picture) =>
    tell("Page.screencastFrame", picture),
  );
  let chrome: ChromePage | undefined;
  chrome = await driveChromePage({
    pipe: {
      send: async (method: string, params: Record<string, unknown> = {}) => {
        await browser.take(method, params);
        // Chrome's own error takes the refused document's place.
        if (method === "Page.navigate")
          setTimeout(() => {
            const error = { id: "page", loaderId: "error", url: "chrome-error://chromewebdata/" };
            browser.renew();
            tell("Page.frameNavigated", { frame: { ...error, unreachableUrl: REFUSED } });
          }, 30);
        return {};
      },
    },
    sessionId: "session",
    targetId: "page",
    events: new Proxy({}, { get: () => () => undefined }),
    open: { allow: () => false, onRefused: () => undefined },
    viewport: size,
    grants: new AskGrants(),
    pictureFromStream: false,
    claims: () => false,
    showWindow: async () => undefined,
    close: () => undefined,
  } as unknown as ChromePageInput);
  const { shown, watcher } = watched();
  chrome.page.watch(watcher);
  return {
    shown,
    paint: browser.paint,
    resize: chrome.page.resize,
    refuse: () =>
      tell("Network.responseReceived", {
        type: "Document",
        frameId: "page",
        requestId: "refused",
        response: { url: REFUSED, status: 200, headers: {} },
      }),
  };
}

describe("a page's picture stream after a resize", () => {
  afterEach(() => vi.useRealTimers());

  it("ends at the page's size when a picture of the old size comes last", async () => {
    vi.useFakeTimers();
    const page = resizedPage(ROOM);
    page.frame(ROOM);
    page.frame(OLD);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.watched.at(-1)).toEqual(ROOM);
    // Once it is right, a page at rest is asked nothing more.
    expect(page.starts()).toBe(1);
  });

  it("stops asking a page that cannot draw, as one stopped on a dialog", async () => {
    vi.useFakeTimers();
    const page = resizedPage(OLD);
    page.frame(OLD);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.starts()).toBe(8);
  });

  // The rule: a picture reaches the watcher only at the size it was drawn at,
  // in whatever order Chrome sends them, and the last one is the page's size.
  // Real Chrome sends each of these around a resize: it gives a picture the
  // page's size of that moment, fits the page it shows into it, and sends up to
  // three as each is encoded.
  // The last is one drawn at a sharp still's scale, whose size Chrome halves.
  it("shows each picture only at the size it was drawn at, in every order of four", async () => {
    vi.useFakeTimers();
    const sent: { says: Size; drawn: Size }[] = [
      { says: ROOM, drawn: ROOM },
      { says: ROOM, drawn: { width: 320, height: 200 } },
      { says: ROOM, drawn: OLD },
      { says: OLD, drawn: OLD },
      { says: { width: 160, height: 186 }, drawn: ROOM },
    ];
    let orders: (typeof sent)[] = [[]];
    let cases = 0;
    for (let length = 1; length <= 4; length += 1) {
      orders = orders.flatMap((order) => sent.map((next) => [...order, next]));
      for (const order of orders) {
        cases += 1;
        const page = resizedPage(ROOM);
        for (const { says, drawn } of order) page.frame(says, drawn);
        const honest = order.filter(({ says, drawn }) => says === drawn);
        expect(page.watched).toEqual(honest.map(({ says }) => says));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(page.pictures).toEqual(page.watched.map(jpegOf));
        expect(page.watched.at(-1)).toEqual(ROOM);
      }
    }
    expect(cases).toBe(780);
  });

  // The same rule for a page of any shape, one that fills the new size too, on
  // a stand-in for what real Chrome was seen to do: each picture says the size
  // the page has as it is taken, and shows the page last drawn, fitted into it.
  // The built-in engine sizes its window first, which cuts that page instead.
  it("never shows a page drawn before a resize, for every three sizes at every pace", async () => {
    vi.useFakeTimers();
    const sizes = [
      { width: 1280, height: 800 },
      { width: 1866, height: 681 },
      { width: 640, height: 400 },
      { width: 1921, height: 1200 },
    ];
    let cases = 0;
    for (const first of sizes)
      for (const second of sizes)
        for (const third of sizes)
          for (const window of [false, true])
            for (const gap of [0, 20, 1_000])
              for (const drawMs of [16, 400])
                for (const encodeMs of [[5], [60, 5], [5, 60]]) {
                  cases += 1;
                  const page = drawingPage(first, drawMs, encodeMs);
                  await vi.advanceTimersByTimeAsync(1_000);
                  void page.resize(second, window);
                  await vi.advanceTimersByTimeAsync(gap);
                  void page.resize(third, window);
                  await vi.advanceTimersByTimeAsync(5_000);
                  const said = `${[first, second, third].map(named).join(" ")} ${window} ${gap} ${drawMs} ${encodeMs}`;
                  expect(
                    page.shown.filter(({ says, shows }) => says !== shows),
                    said,
                  ).toEqual([]);
                  expect(page.shown.at(-1)?.says, said).toBe(named(third));
                }
    expect(cases).toBe(2_304);
  });

  // A page held at a refused address loses its pictures, none of them
  // acknowledged, so its stream starts anew after it (`TopDocuments`): never
  // while a resize holds it, and always by the end.
  it("starts again at the page's size after a refused address, whenever a resize comes", async () => {
    vi.useFakeTimers();
    const sizes = [OLD, { width: 1866, height: 681 }, { width: 640, height: 400 }];
    let cases = 0;
    for (const first of sizes)
      for (const next of sizes)
        for (const resizedAt of [0, 90, 100, 110, 131, 140, 160, 300, 600])
          for (const drawMs of [16, 200])
            for (const encodeMs of [[5], [60, 5], [5, 60]]) {
              cases += 1;
              const page = await refusedPage(first, drawMs, encodeMs);
              await vi.advanceTimersByTimeAsync(1_000);
              setTimeout(page.refuse, 100);
              // Drawn on while it is held: more pictures than Chrome sends unheard.
              for (let at = 101; at < 131; at += 5) setTimeout(page.paint, at);
              setTimeout(() => void page.resize(next).catch(() => undefined), resizedAt);
              await vi.advanceTimersByTimeAsync(5_000);
              const said = `${named(first)} ${named(next)} ${resizedAt} ${drawMs} ${encodeMs}`;
              const before = page.shown.length;
              page.paint();
              await vi.advanceTimersByTimeAsync(100);
              expect(page.shown.length, said).toBe(before + 1);
              expect(
                page.shown.filter(({ says, shows }) => says !== shows),
                said,
              ).toEqual([]);
              expect(page.shown.at(-1)?.says, said).toBe(named(next));
            }
    expect(cases).toBe(486);
  });
});
