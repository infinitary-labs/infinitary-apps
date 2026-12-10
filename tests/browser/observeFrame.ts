import colors from "../../.claude/skills/infinitary-design/tokens/colors.css?raw";
import effects from "../../.claude/skills/infinitary-design/tokens/effects.css?raw";
import spacing from "../../.claude/skills/infinitary-design/tokens/spacing.css?raw";
import typography from "../../.claude/skills/infinitary-design/tokens/typography.css?raw";
import script from "../../src/renderer/src/plugins/builtin/observe/observe.frame.js?frame-script";
import html from "../../src/renderer/src/plugins/builtin/observe/observe.html?raw";
import {
  FIRSTMATE_SESSION_ID,
  type ObserveSessionDetail,
  type ObserveSessionSummary,
  type ObserveTurn,
} from "../../src/shared/observe";
import type { PersonalExtensionView } from "../../src/shared/personal/manifest";
import type { ReadName, ReadResult } from "../../src/shared/reads";

/**
 * The Observe frame program and its stylesheet, the very text the app's own
 * panel imports, driven through its bridge contract in Chromium. Scroll
 * height, wrapping, resize, focus and node lifetime must be measured by a
 * layout engine, so these replaced the fake-DOM tests (docs/dev-observe.md).
 *
 * Each test draws the program in a frame of its own, as the app draws it in
 * a frame, so no test sees a document, listener or scroll another left.
 *
 * What the test publishes as the host has the Observe reads' own shapes
 * (`src/shared/observe.ts`, through `ReadResult`), so a session, turn or
 * usage field the host changes fails the typecheck here instead of leaving
 * the frame read a shape the host no longer sends (INF-2456, repairing the
 * hand-built stand-ins INF-2417's ledger found).
 */

const tokens = [colors, typography, spacing, effects].join("\n");

export const main: ObserveSessionSummary = {
  id: FIRSTMATE_SESSION_ID,
  kind: "orchestrator",
  title: "First mate",
  taskId: "firstmate",
  repo: null,
  model: null,
  status: "streaming",
  startedAt: null,
  endedAt: null,
  usage: null,
  error: null,
  authFailure: false,
  backend: "pi",
  transcriptNote: null,
  routing: null,
};

export const crew = (id: string): ObserveSessionSummary => ({
  ...main,
  id,
  taskId: id,
  title: `Crew ${id}`,
  kind: "crewmate",
});

/** The first turn's clock, in milliseconds since the epoch. */
const FIRST_TURN_AT = 1000;

/** Turn i repeats its evidence line i modulo this many times, so row heights vary. */
const EVIDENCE_REPEATS = 17;

export const turns = (count: number): ObserveTurn[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    at: FIRST_TURN_AT + i,
    kind: "assistant",
    text: `Message ${i}\n${"Wrapped evidence. ".repeat(i % EVIDENCE_REPEATS)}`,
  }));

export const detailOf = (
  session: ObserveSessionSummary,
  of: ObserveTurn[],
): ObserveSessionDetail => ({
  ...session,
  turns: of,
  threads: [],
});

type MountOverrides = Partial<PersonalExtensionView> & { id: string };

/** A panel of the captain's own as `personal.mounts` lists it, on the left rail's top. */
export const mount = (overrides: MountOverrides): PersonalExtensionView => ({
  source: "yours",
  by: null,
  title: overrides.id,
  placement: { x: "left", y: "top" },
  order: 0,
  size: "content",
  present: true,
  ownPresence: false,
  moves: false,
  running: false,
  reads: [],
  sql: [],
  panel: null,
  frame: { version: "0123456789abcdef" },
  server: null,
  cardViews: [],
  cards: {},
  header: [],
  commands: [],
  error: null,
  ...overrides,
});

type Callback = (value: unknown) => void;

type Failure = (error: Error) => void;

/**
 * The frame's world as this test plays the host: each read's newest
 * callback and error callback, and the session callback it replaced.
 */
type ObserveWindow = Window & {
  inf: unknown;
  callbacks: Record<string, Callback>;
  failures: Record<string, Failure | undefined>;
  oldDetail: Callback | undefined;
};

let frame: HTMLIFrameElement;

export const view = () => frame.contentWindow as ObserveWindow;

export const doc = () => frame.contentDocument as Document;

export const one = (selector: string) => doc().querySelector<HTMLElement>(selector);

export const scroller = () => one("[data-observe-transcript]") as HTMLElement;

export const list = () => one("[data-observe-session-list]") as HTMLElement;

const WHITESPACE_RUN = /\s+/g;

export const words = (node: Node | null) => (node?.textContent ?? "").replace(WHITESPACE_RUN, " ");

/** Windowing measures newly mounted rows, then fills the corrected range, over this many frames. */
const SETTLE_FRAMES = 4;

export async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_FRAMES; i++)
    await new Promise((done) => view().requestAnimationFrame(done));
}

export async function publish<N extends ReadName>(read: N, value: ReadResult<N>): Promise<void> {
  view().callbacks[read]?.(value);
  await settle();
}

/** The host's answer that a read it accepted failed: the frame's error callback for it. */
export async function fail(read: ReadName, message: string): Promise<void> {
  view().failures[read]?.(new Error(message));
  await settle();
}

export function size(width: number, height: number): void {
  frame.style.width = `${width}px`;
  frame.style.height = `${height}px`;
}

/** Whether any of `element` shows in the frame's viewport, clipped by its scrollers, as an intersection observer reads it. */
export function inViewport(element: Element | null | undefined): Promise<boolean> {
  if (!element) return Promise.resolve(false);
  return new Promise((done) => {
    const observer = new (view() as unknown as typeof globalThis).IntersectionObserver(
      ([entry]) => {
        observer.disconnect();
        done((entry?.intersectionRatio ?? 0) > 0);
      },
    );
    observer.observe(element);
  });
}

export function transcriptRow(text: string): HTMLElement | undefined {
  return [...scroller().querySelectorAll<HTMLElement>("[data-observe-turn]")].find((row) =>
    words(row).includes(text),
  );
}

export function visibleAnchor() {
  const el = scroller();
  const top = el.getBoundingClientRect().top;
  const row = [...el.querySelectorAll<HTMLElement>("[data-window-id]")].find(
    (row) => row.getBoundingClientRect().bottom > top,
  );
  return { id: row?.dataset.windowId, offset: (row?.getBoundingClientRect().top ?? 0) - top };
}

/** A read whose subscription the host refuses, with the refusal's message. */
type Refusal = { read: ReadName; message: string };

/** The frame's starting size in pixels, a wide Settings pane's. */
const FRAME_WIDTH = 1000;

const FRAME_HEIGHT = 650;

/**
 * Draws the program in a fresh frame and publishes the first mate alone.
 * A refused read pushes nothing, so then nothing is published.
 */
export async function drawObserve(refused?: Refusal): Promise<void> {
  frame?.remove();
  frame = document.createElement("iframe");
  frame.style.border = "0";
  frame.srcdoc = `<!doctype html><style>${tokens}\n* { box-sizing: border-box; } body { margin: 0; font-family: var(--font-ui); background: var(--bg-0); color: var(--fg-1); }</style>${html}`;
  const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
  size(FRAME_WIDTH, FRAME_HEIGHT);
  document.body.replaceChildren(frame);
  await loaded;
  const win = view();
  win.callbacks = {};
  win.failures = {};
  win.inf = {
    subscribe(read: string, _args: unknown, onNext: Callback, onError?: Failure) {
      if (read === "observe.session") win.oldDetail = win.callbacks[read];
      win.callbacks[read] = onNext;
      win.failures[read] = onError;
      const ready =
        read === refused?.read ? Promise.reject(new Error(refused.message)) : Promise.resolve();
      return { ready, unsubscribe: async () => {} };
    },
  };
  const program = doc().createElement("script");
  program.textContent = script;
  doc().body.append(program);
  if (refused) await settle();
  else await publish("observe.sessions", [main]);
}
