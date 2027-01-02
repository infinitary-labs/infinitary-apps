import { WEB_NAVIGATION } from "../pageMoves";
import { pageDrawn } from "../pageProtocol";
import type { SessionSend } from "../taskBrowserFrames";

/** How long a command waits for a document to be past a refused one. */
const PAST_MS = 10_000;

/**
 * The kinds the host's own loads of a frame take in turn. Chrome drops a load
 * like the one under way, of the same address and kind, and one a crewmate
 * asks for has neither of these.
 */
const KINDS = ["link", "auto_bookmark"] as const;

/** What a page at a refused document still tells the host: its loads, and the frames and workers Chrome holds for it. */
const TOLD_WHILE_HELD = new Set([
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
  "Page.frameNavigated",
  "Page.frameStartedLoading",
  "Page.frameStoppedLoading",
  "Page.javascriptDialogClosed",
  "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Security.certificateError",
  "Inspector.targetCrashed",
]);

/** What a frame's document says or asks for, told with its frame. */
const SAID_BY_FRAME = new Set([
  "Network.requestWillBeSent",
  "Page.fileChooserOpened",
  "Page.frameStartedNavigating",
  "Page.javascriptDialogOpening",
]);

/** A session of the page's: a frame's in a process of its own, or none for the page's. */
type Session = string | undefined;

/** One of the page's frames, or the page itself. */
type Frame = {
  parent?: string;
  /** The address its load was last judged at. */
  judged?: { load: string; url: string };
  /** The origin of its last refused answer, until the policy allows an address there. */
  refused?: string;
  /** Whether nothing the policy allowed has shown since its last refused answer. */
  barred?: boolean;
  /** Whether a refused document made it. */
  within?: boolean;
  /** How many loads of its own the host has sent it. */
  sent?: number;
};

/** A refused document a frame or the page is on its way past. */
type Left = {
  load: string;
  url: string;
  /** The sessions it can run in and be read through. */
  at: Session[];
  /** Whether their loads go past service workers for it. */
  pastWorkers: boolean;
  /** Whether another load has asked for its address since. */
  passed?: boolean;
  /** Whether Chrome showed it. */
  shown?: boolean;
  /** Whether what comes after it is there. */
  replaced?: boolean;
  /** The session Chrome holds for the error. */
  error?: Session;
};

const originOf = (url: string): string | undefined => URL.parse(url)?.origin;

/**
 * The documents of a Chrome page and its frames, each put to the core's
 * policy once (docs/task-browser.md, "The page's own loads"): as Chrome
 * pauses a document's request, or as it tells of the document's answer, which
 * comes ahead of everything the document does. For a refused answer the host
 * takes the page or the frame on to Chrome's error at that address. Until
 * that error is drawn, nothing the document tells is given on and nothing is
 * read where it can run: the whole page for the page's own, and for a
 * frame's, the page's session and the ones it can be in.
 */
export class JudgedDocuments {
  private readonly frames = new Map<string, Frame>();
  private readonly lefts = new Map<string, Left>();
  /** The session each frame's session was attached through. */
  private readonly parents = new Map<Session, Session>();
  /** Each script context told of, by its session and number. */
  private readonly contexts = new Map<string, { refused: boolean }>();
  private readonly waiting = new Set<() => void>();
  /** The refused answers of the page, and of its frames by where each could run. */
  private pageRefusals = 0;
  private readonly refusals = new Map<Session, number>();

  constructor(
    private readonly top: string,
    private readonly judge: (url: string, frameId: string) => boolean,
    /** Chrome's own protocol, past the hold. */
    private readonly send: SessionSend,
    /** The page and its frames are past every refused document and answer again. */
    private readonly freed: () => void,
  ) {}

  /** The policy's answer for a document's request Chrome paused. */
  request(frameId: string, load: string, url: string): boolean {
    const frame = this.of(frameId);
    // A frame a refused document made goes with it.
    if (frame.within) return false;
    frame.judged = { load, url };
    const left = this.lefts.get(frameId);
    if (left && left.load !== load) left.passed = true;
    // What the host left is refused without asking the policy twice.
    if (left && (left.load === load || left.url === url)) {
      // The host's own load is past them by now.
      if (left.load !== load) this.workersBack(left);
      return false;
    }
    const allowed = this.judge(url, frameId);
    // A held document's requests for its own files come here too.
    if (allowed && !left && frame.refused === originOf(url)) frame.refused = undefined;
    return allowed;
  }

  /** An event of the page's own session, or of one under it. */
  onEvent(method: string, params: Record<string, unknown>, from: Session): void {
    const frameId = String(params.frameId);
    if (method === "Network.responseReceived") {
      if (params.type !== "Document" || !params.frameId) return;
      const { url } = params.response as { url?: string };
      this.answered(frameId, String(params.requestId), String(url), from);
    } else if (method === "Network.requestWillBeSent") {
      // Chrome's own redirects, such as to https, name an address nobody asked for.
      const hop = params.redirectResponse as
        | { url?: string; fromServiceWorker?: boolean }
        | undefined;
      if (params.type !== "Document" || !params.frameId || !hop?.fromServiceWorker) return;
      this.answered(frameId, String(params.requestId), String(hop.url), from);
    } else if (method === "Page.frameAttached") {
      // One that comes back to its page's process is told of as new again.
      if (this.frames.has(frameId)) return;
      const parent = String(params.parentFrameId);
      const { barred, within } = this.of(parent);
      this.frames.set(frameId, { parent, within: barred || within });
    } else if (method === "Page.frameDetached") {
      if (params.reason === "swap" || frameId === this.top) return;
      this.endUnder(frameId);
      const left = this.lefts.get(frameId);
      if (left) void this.past(frameId, left, undefined);
      this.frames.delete(frameId);
    } else if (method === "Page.frameNavigated") {
      const frame = params.frame as {
        id: string;
        loaderId: string;
        url: string;
        unreachableUrl?: string;
      };
      if (frame.id === this.top) return;
      this.shows(frame.id, frame.loaderId, frame.url, frame.unreachableUrl !== undefined, from);
    } else if (method === "Runtime.executionContextCreated") {
      const { id, auxData } = params.context as { id: number; auxData?: { frameId?: string } };
      const by = this.frames.get(String(auxData?.frameId));
      this.contexts.set(`${from} ${id}`, { refused: (by?.barred || by?.within) ?? false });
    } else if (method === "Runtime.executionContextDestroyed") {
      this.contexts.delete(`${from} ${String(params.executionContextId)}`);
    } else if (method === "Runtime.executionContextsCleared") {
      this.forget(from);
    } else if (method === "Target.attachedToTarget") {
      this.parents.set(String(params.sessionId), from);
      const info = params.targetInfo as { targetId?: string } | undefined;
      const left = this.lefts.get(String(info?.targetId));
      if (left?.passed) left.error = String(params.sessionId);
    } else if (method === "Target.detachedFromTarget") {
      for (const [id, left] of this.lefts)
        if (left.error === params.sessionId && !left.replaced) this.goOn(id, left);
      this.parents.delete(String(params.sessionId));
      this.forget(String(params.sessionId));
    }
  }

  /** Chrome has an answer for a document's address. */
  private answered(frameId: string, load: string, url: string, from: Session): void {
    const frame = this.of(frameId);
    const before = this.lefts.get(frameId);
    if (!WEB_NAVIGATION.test(url) || frame.within || before?.load === load) return;
    if (frame.judged?.load === load && frame.judged.url === url) return;
    if (this.request(frameId, load, url)) return;
    const page = frameId === this.top;
    // A frame can be on its way home, to the process its parent is in.
    const at = page
      ? [undefined]
      : [...new Set([...(before?.at ?? []), undefined, from, this.parents.get(from)])];
    if (page) this.pageRefusals += 1;
    else for (const to of at) this.refusals.set(to, (this.refusals.get(to) ?? 0) + 1);
    frame.refused = originOf(url);
    frame.barred = true;
    const left: Left = { load, url, at, pastWorkers: true, shown: before?.shown };
    this.lefts.set(frameId, left);
    this.goOn(frameId, left);
  }

  /**
   * The page or a frame shows a load's document, or Chrome's error for it
   * (`failed`). Answers whether it is the host's to tell of. A refused
   * document may have moved on itself, to one written in it, so only one the
   * policy was asked about since ends the hold.
   */
  shows(frameId: string, load: string, url: string, failed: boolean, from: Session): boolean {
    const frame = this.of(frameId);
    // One Chrome had ready, kept whole for going back or made ahead of a
    // press, came with no load to ask about.
    if (!failed && frame.judged?.load !== load) this.answered(frameId, load, url, from);
    const left = this.lefts.get(frameId);
    if (left && left.load === load) {
      left.shown = true;
      return false;
    }
    if (left && !failed && frame.judged?.load !== load) {
      this.goOn(frameId, left);
      return false;
    }
    if (!failed) frame.barred = false;
    // A new document ends every frame of the last one.
    this.endUnder(frameId);
    if (left) {
      left.replaced = true;
      void this.past(frameId, left, from);
    }
    return true;
  }

  /** Whether the page tells and answers nothing for now. */
  get held(): boolean {
    return this.lefts.has(this.top);
  }

  /** Whether Chrome may still be at the page's refused document. */
  get atRefused(): boolean {
    const left = this.lefts.get(this.top);
    return left !== undefined && !left.replaced;
  }

  /**
   * Whether a frame Chrome holds in a process of its own may run: never one
   * at a refused document or made by one, so it asks for nothing. The target
   * Chrome holds after the host's own load is for its error.
   */
  mayRun(frameId: string): boolean {
    const left = this.lefts.get(frameId);
    return !this.atRefused && !this.frames.get(frameId)?.within && (!left || left.passed === true);
  }

  /**
   * Whether a file a frame or the page offers is the task's. A refused
   * document that is slow to leave can still offer one of its own site's
   * after the hold, even once the page or the frame has moved on again, and
   * Chrome names the frame alone.
   */
  givesFile(frameId: string, url: string): boolean {
    if (this.held || this.lefts.has(frameId)) return false;
    const frame = this.frames.get(frameId);
    return !frame?.within && (!frame?.refused || originOf(url) !== frame.refused);
  }

  /** Whether an event is one the host still takes. */
  tells(method: string, params: Record<string, unknown>, from: Session): boolean {
    if (this.held) return TOLD_WHILE_HELD.has(method);
    // Neither says which frame it holds.
    if (method === "Page.screencastFrame" || method === "Log.entryAdded") {
      return this.lefts.size === 0;
    }
    if (method === "Runtime.executionContextDestroyed") return true;
    const thrown = params.exceptionDetails as { executionContextId?: number } | undefined;
    const context = thrown?.executionContextId ?? params.executionContextId;
    if (context !== undefined) {
      const by = this.contexts.get(`${from} ${String(context)}`);
      return by ? !by.refused : this.lefts.size === 0;
    }
    if (!SAID_BY_FRAME.has(method)) return true;
    const frameId = String(params.frameId);
    if (this.frames.get(frameId)?.within) return false;
    // A frame's own load is listed as any refused one is.
    return params.type === "Document" || !this.lefts.has(frameId);
  }

  /** Resolves once nothing holds a session, and fails when that takes too long. */
  async ready(to?: Session): Promise<void> {
    if (!this.holds(to)) return;
    await new Promise<void>((resolve, reject) => {
      const free = (): void => {
        if (this.holds(to)) return;
        clearTimeout(late);
        this.waiting.delete(free);
        resolve();
      };
      const late = setTimeout(() => {
        this.waiting.delete(free);
        reject(new Error("the page is at a refused address"));
      }, PAST_MS);
      this.waiting.add(free);
    });
  }

  /**
   * Runs a command on a session once it is not held. One it was held during
   * fails as a command its page left does, except an input, whose answer
   * holds nothing of the page's.
   */
  async command<T>(method: string, to: Session, run: () => Promise<T>): Promise<T> {
    if (this.holds(to)) await this.ready(to);
    const refusals = this.refusalsAt(to);
    const answer = await run();
    // i18n-exempt: the domain of Chrome's protocol, never shown
    if (refusals !== this.refusalsAt(to) && !method.startsWith("Input.")) {
      throw new Error("the page moved on");
    }
    return answer;
  }

  /** The page is gone, so nothing waits for it. */
  close(): void {
    this.lefts.clear();
    this.free();
  }

  private of(frameId: string): Frame {
    const known = this.frames.get(frameId);
    if (known) return known;
    const frame: Frame = {};
    this.frames.set(frameId, frame);
    return frame;
  }

  private holds(to: Session): boolean {
    return this.held || [...this.lefts.values()].some(({ at }) => at.includes(to));
  }

  private refusalsAt(to: Session): number {
    return this.pageRefusals + (this.refusals.get(to) ?? 0);
  }

  /**
   * To Chrome's error at a refused address, past every worker. It is sent
   * again when Chrome lets go of the session it held for a frame's error, as
   * the frame's refused document comes up: that load would never end.
   */
  private goOn(frameId: string, left: Left): void {
    const { url, at } = left;
    const frame = this.of(frameId);
    left.pastWorkers = true;
    left.error = undefined;
    for (const to of at) this.tell("Network.setBypassServiceWorker", { bypass: true }, to);
    const transitionType = KINDS[(frame.sent ?? 0) % KINDS.length];
    frame.sent = (frame.sent ?? 0) + 1;
    const load = frameId === this.top ? { url } : { url, frameId };
    this.tell("Page.navigate", { ...load, transitionType }, undefined);
  }

  /** Loads get their sites' service workers again, where no other refused document needs them past. */
  private workersBack(left: Left): void {
    if (!left.pastWorkers) return;
    left.pastWorkers = false;
    const others = [...this.lefts.values()].filter((each) => each.pastWorkers);
    for (const to of left.at) {
      if (others.some(({ at }) => at.includes(to))) continue;
      this.tell("Network.setBypassServiceWorker", { bypass: false }, to);
    }
  }

  private endUnder(frameId: string): void {
    for (const [id, left] of this.lefts) {
      if (this.isUnder(id, frameId)) void this.past(id, left, undefined);
    }
  }

  private isUnder(frameId: string, above: string): boolean {
    if (above === this.top) return frameId !== this.top;
    let at = this.frames.get(frameId)?.parent;
    while (at !== undefined && at !== above) at = this.frames.get(at)?.parent;
    return at === above;
  }

  /** What comes after a refused document is there, in a session: the hold ends once it is drawn. */
  private async past(frameId: string, left: Left, from: Session): Promise<void> {
    this.workersBack(left);
    // Chrome keeps the last document's picture up until the next one draws.
    await this.drawn(undefined);
    if (left.shown && from !== undefined) await this.drawn(from);
    if (this.lefts.get(frameId) !== left) return;
    this.workersBack(left);
    this.lefts.delete(frameId);
    this.free();
    if (this.lefts.size === 0) this.freed();
  }

  private drawn(to: Session): Promise<unknown> {
    return pageDrawn((method, params) => this.send(method, params, to));
  }

  private free(): void {
    for (const free of [...this.waiting]) free();
  }

  private forget(session: Session): void {
    for (const key of this.contexts.keys()) {
      if (key.startsWith(`${session} `)) this.contexts.delete(key);
    }
  }

  private tell(method: string, params: Record<string, unknown>, to: Session): void {
    void this.send(method, params, to).catch(() => undefined);
  }
}
