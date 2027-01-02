import type { OnBeforeRequestListenerDetails, WebContents, WebFrameMain } from "electron";

/** An address a site answers. */
export const WEB_NAVIGATION = /^https?:/i;

/** The page's own place among its frames', whose tree nodes count from 1. */
const PAGE = 0;
/** The place of a frame the engine does not name. */
const UNNAMED = -1;

/** Why loads go past their sites' service workers for now: a place whose load is refused, or the page's missing guard. */
type PastWorkers = "unguarded" | number;

/** Who asked for a frame's document, as `topPageOf` reads it. */
export type FrameAsker = { initiatorOrigin?: string; frame?: WebFrameMain | null };

type RequestDetails = Pick<
  OnBeforeRequestListenerDetails,
  "url" | "resourceType" | "frame" | "initiatorOrigin"
>;

/** Asks the core's policy about a page's own address, or about a frame's with who asked for it. */
type Judge = (url: string, asker?: FrameAsker) => boolean;

/** The address a place's load is at, and the policy's answer: none when only its request can tell who asked. */
type Turn = {
  url: string;
  allowed: boolean | undefined;
  asker?: FrameAsker;
  /** The frame as the page's protocol names it. */
  frameId?: string;
  /** Whether the same address loads again, so its answer stands. */
  again?: boolean;
};

const moves = new WeakMap<WebContents, PageMoves>();

/** An address without its fragment, which a load's start and its request need not name alike. */
function pageOf(url: string): string {
  const at = url.indexOf("#");
  return at < 0 ? url : url.slice(0, at);
}

function placeOf(isPage: boolean, frame: WebFrameMain | null | undefined): number {
  return isPage ? PAGE : (frame?.frameTreeNodeId ?? UNNAMED);
}

/** Who asked for a frame's load; null when the engine can no longer read it. */
function askerOf(event: {
  initiator?: WebFrameMain | null;
  frame: WebFrameMain | null;
}): FrameAsker | null {
  try {
    return { initiatorOrigin: event.initiator?.origin, frame: event.frame };
  } catch {
    return null;
  }
}

/**
 * Where a built-in engine page's own loads and its frames' go
 * (docs/task-browser.md, "The page's own loads"). The policy is asked about
 * each address as a load turns to it, once: as the load starts and at every
 * redirect. The load's request then gets that answer from its session's
 * request hook (`answerFor`), which alone ends a refused load, so the page or
 * the frame shows the engine's own error at the refused address.
 */
export class PageMoves {
  private readonly at = new Map<number, Turn>();
  private readonly past = new Set<PastWorkers>();
  /** The sessions of the page's frames in processes of their own. */
  private readonly frames = new Set<string>();
  /** The sessions whose loads go past service workers now; the page's own has no name. */
  private readonly bypassed = new Set<string | undefined>();
  /** The frame the page's protocol last told a load of, which it does just ahead of the engine. */
  private starting: { frameId: string; url: string } | undefined;
  private leaving = false;

  constructor(
    private readonly contents: WebContents,
    private readonly judge: Judge,
  ) {
    moves.set(contents, this);
    contents.debugger.on("message", (_event, method, params: Record<string, unknown>) => {
      const session = String(params.sessionId);
      if (method === "Page.frameStartedNavigating") {
        this.starting = { frameId: String(params.frameId), url: String(params.url) };
      } else if (method === "Target.attachedToTarget") this.frames.add(session);
      else if (method === "Target.detachedFromTarget") {
        this.frames.delete(session);
        this.bypassed.delete(session);
      }
    });
    contents.on("did-start-navigation", (event) => {
      if (event.isSameDocument) return;
      const place = placeOf(event.isMainFrame, event.frame);
      if (place === PAGE) this.leaving = false;
      const before = this.at.get(place);
      if (!WEB_NAVIGATION.test(event.url)) this.at.delete(place);
      else if (before?.again && before.url === pageOf(event.url)) before.again = false;
      else this.turnTo(place, event.url, place === PAGE ? undefined : askerOf(event));
      const turn = this.at.get(place);
      if (turn && this.starting && pageOf(this.starting.url) === turn.url) {
        turn.frameId = this.starting.frameId;
      }
      // The engine reads this for the load once its listeners have run, and
      // never again for that load.
      this.pastWorkers(place, turn !== undefined && turn.allowed !== true);
    });
    contents.on("will-redirect", (event) => {
      if (!WEB_NAVIGATION.test(event.url)) return;
      const place = placeOf(event.isMainFrame, event.frame);
      const before = this.at.get(place);
      // A load past workers from its start asks at its request.
      if (before && before.allowed === undefined) {
        before.url = pageOf(event.url);
        return;
      }
      const asker = place === PAGE ? undefined : (before?.asker ?? {});
      const turn = this.turnTo(place, event.url, asker);
      if (turn.allowed) return;
      // The load began with its sites' workers, so it is ended here and one of
      // the host's own takes the page or the frame to the address past them.
      event.preventDefault();
      turn.again = true;
      turn.frameId = before?.frameId;
      if (place === PAGE) this.leaving = true;
      const { url } = event;
      // Electron is still inside the load it ends here.
      setImmediate(() => {
        if (contents.isDestroyed() || this.at.get(place) !== turn) return;
        if (place === PAGE) contents.loadURL(url).catch(() => undefined);
        else if (turn.frameId) this.tell("Page.navigate", { url, frameId: turn.frameId });
      });
    });
    // A new document of the page ends every frame it had.
    contents.on("did-navigate", () => this.framesSettled(true));
    contents.on("did-stop-loading", () => this.framesSettled(false));
  }

  static of(contents: WebContents): PageMoves | undefined {
    return moves.get(contents);
  }

  /** The policy's answer for a document's request, or nothing when its load never turned to that address. */
  answerFor(details: RequestDetails): boolean | undefined {
    const place = placeOf(details.resourceType === "mainFrame", details.frame);
    // Its request is past the choice of a worker, so the page around it has its own back.
    if (place !== PAGE) this.pastWorkers(place, false);
    const turn = this.at.get(place);
    if (turn?.url !== pageOf(details.url)) return undefined;
    // A frame that asked and was gone by the load's start is named by the request alone.
    const unnamed = turn.asker && turn.asker.initiatorOrigin === undefined;
    return unnamed && turn.allowed && details.initiatorOrigin !== undefined
      ? undefined
      : turn.allowed;
  }

  /** Whether a refused redirect ended the page's load and the one that shows it has not begun. */
  get betweenLoads(): boolean {
    return this.leaving;
  }

  /** The same load over from its start, at the address it is at. */
  startOver(): void {
    const turn = this.at.get(PAGE);
    if (turn) turn.again = true;
    this.contents.reload();
  }

  /** Takes loads past service workers while any reason holds; the engine needs its network domain on first. */
  pastWorkers(why: PastWorkers, on: boolean): void {
    if (on) this.past.add(why);
    else this.past.delete(why);
    const bypass = this.past.size > 0;
    for (const session of [undefined, ...this.frames]) {
      if (this.bypassed.has(session) === bypass) continue;
      if (bypass) this.bypassed.add(session);
      else this.bypassed.delete(session);
      // The page's own domain is on already, and a frame's only for this.
      if (session && bypass) this.tell("Network.enable", { maxPostDataSize: 1 }, session);
      this.tell("Network.setBypassServiceWorker", { bypass }, session);
      if (session && !bypass) this.tell("Network.disable", {}, session);
    }
  }

  private framesSettled(gone: boolean): void {
    for (const why of this.past) {
      if (typeof why === "number" && why !== PAGE) this.pastWorkers(why, false);
    }
    if (gone) for (const place of this.at.keys()) if (place !== PAGE) this.at.delete(place);
  }

  private turnTo(place: number, url: string, asker: FrameAsker | null | undefined): Turn {
    const turn: Turn =
      asker === null
        ? { url: pageOf(url), allowed: undefined }
        : { url: pageOf(url), allowed: this.judge(url, asker), asker };
    this.at.set(place, turn);
    return turn;
  }

  private tell(method: string, params: Record<string, unknown>, session?: string): void {
    void this.contents.debugger.sendCommand(method, params, session).catch(() => undefined);
  }
}
