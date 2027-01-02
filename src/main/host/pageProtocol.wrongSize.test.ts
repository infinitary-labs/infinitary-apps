import type { HostPageEvents } from "@core/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AskGrants,
  layOut,
  type ProtocolPage,
  protocolMessage,
  protocolState,
  screencast,
  takeSize,
} from "./pageProtocol";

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
 * A watched page that draws `drawMs` after it takes each size, in a browser whose
 * pictures take `encodeMs` each in turn. `shown` is what each picture the
 * watcher got says, and the size the page had as it drew what it shows.
 */
function drawingPage(size: Size, drawMs: number, encodeMs: number[]) {
  let laidOut = size;
  let drawn = size;
  let cut = false;
  let room: Size | undefined;
  let taken = 0;
  let given = 0;
  let drew = 0;
  const waits: { for: number; done: () => void }[] = [];
  const take = (): void => {
    if (!room) return;
    const says = laidOut;
    const within = fitted(laidOut, {
      width: Math.min(room.width, laidOut.width),
      height: Math.min(room.height, laidOut.height),
    });
    const picture = Buffer.concat([
      Buffer.from(jpegOf(cut ? within : fitted(drawn, within)), "base64"),
      Buffer.from(named(drawn)),
    ]);
    setTimeout(
      () => {
        protocolMessage(page, state, "Page.screencastFrame", {
          data: picture.toString("base64"),
          sessionId: 1,
          metadata: { deviceWidth: says.width, deviceHeight: says.height },
        });
      },
      encodeMs[taken++ % encodeMs.length],
    );
  };
  const page = browserPage(async (method, params) => {
    if (method === "Page.startScreencast") {
      room = { width: Number(params.maxWidth), height: Number(params.maxHeight) };
      take();
    }
    if (method === "Page.stopScreencast") room = undefined;
    if (method === "Emulation.setDeviceMetricsOverride") {
      const next = { width: Number(params.width), height: Number(params.height) };
      const nth = ++given;
      laidOut = next;
      take();
      setTimeout(() => {
        drew = nth;
        drawn = next;
        if (nth === given) cut = false;
        take();
        for (const wait of waits) if (wait.for <= nth) wait.done();
      }, drawMs);
    }
    if (String(params.expression).includes("requestAnimationFrame") && drew < given)
      await new Promise<void>((done) => waits.push({ for: given, done }));
  });
  const state = protocolState(page, size);
  const shown: { says: string; shows: string }[] = [];
  state.watcher = (frame) =>
    shown.push({
      says: named(frame),
      shows: Buffer.from(frame.data, "base64").subarray(jpegHead).toString(),
    });
  const send = <T>(method: string, params?: Record<string, unknown>) =>
    page.sendTo<T>(method, params);
  screencast(send, state);
  const sizeWindow = (next: Size): void => {
    laidOut = next;
    cut = true;
    take();
  };
  return {
    shown,
    resize: (next: Size, window: boolean) =>
      takeSize(send, state, next, () => {
        if (window) sizeWindow(next);
        return layOut(send, state);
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
});
