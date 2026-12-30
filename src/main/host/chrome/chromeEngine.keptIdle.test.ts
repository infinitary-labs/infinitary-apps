import { EventEmitter } from "node:events";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { HostBrowserOpen, HostCookie, HostPageEvents } from "@core/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { type ChromeEngine, createChromeEngine } from "./chromeEngine";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

/**
 * The kept profile's Chrome once no browser is open in it (outside issue
 * #2653): it stops after a minute and carries the cookies it held only for
 * its session to its next start. A stand-in answers for Chrome: it keeps
 * only cookies with an expiry across a start, as Chrome keeps them on disk,
 * and the cookies are Chrome 159's own readings of what a site set.
 */

type Message = { id: number; method: string; params?: Record<string, unknown> };
type Cookie = Record<string, unknown> & { name: string; domain: string; path: string };

/** Chrome 159's reading of a site's session cookie, set as `club=member; Path=/`. */
const CLUB: Cookie = {
  name: "club",
  value: "member",
  domain: "localhost",
  path: "/",
  expires: -1,
  size: 10,
  httpOnly: false,
  secure: false,
  session: true,
  priority: "Medium",
  sourceScheme: "NonSecure",
  sourcePort: 59414,
};
/** One set as `prio=1; Path=/; Priority=High; HttpOnly; SameSite=Lax`. */
const PRIO: Cookie = {
  name: "prio",
  value: "1",
  domain: "localhost",
  path: "/",
  expires: -1,
  size: 5,
  httpOnly: true,
  secure: false,
  session: true,
  sameSite: "Lax",
  priority: "High",
  sourceScheme: "NonSecure",
  sourcePort: 59414,
};
/** One a frame from 127.0.0.1 set under a page on localhost, `chips=1; Path=/; Secure; SameSite=None; Partitioned`. */
const CHIPS: Cookie = {
  name: "chips",
  value: "1",
  domain: "127.0.0.1",
  path: "/",
  expires: -1,
  size: 6,
  httpOnly: false,
  secure: true,
  session: true,
  sameSite: "None",
  priority: "Medium",
  sourceScheme: "Secure",
  sourcePort: 59414,
  partitionKey: { topLevelSite: "http://localhost", hasCrossSiteAncestor: true },
};
/**
 * The same name set as `club=frame; Path=/` by the site's own page in an
 * `<iframe credentialless>` under it: Chrome 159 keeps it in a partition it
 * cannot name, with no `partitionKey` and `partitionKeyOpaque` false.
 */
const FRAME_CLUB: Cookie = {
  name: "club",
  value: "frame",
  domain: "localhost",
  path: "/",
  expires: -1,
  size: 9,
  httpOnly: false,
  secure: false,
  session: true,
  priority: "Medium",
  sourceScheme: "NonSecure",
  sourcePort: 59414,
  partitionKeyOpaque: false,
};
/** One a site keeps for a day, `persist=1; Path=/; Max-Age=86400`, which Chrome keeps on disk. */
const PERSIST: Cookie = {
  name: "persist",
  value: "1",
  domain: "localhost",
  path: "/",
  expires: 1_798_444_800,
  size: 8,
  httpOnly: false,
  secure: false,
  session: false,
  priority: "Medium",
  sourceScheme: "NonSecure",
  sourcePort: 59414,
};

const MINUTE = 60_000;

/** One start of the stand-in Chrome. */
class Chrome {
  readonly written: Record<string, unknown>[] = [];
  readonly asked: string[] = [];
  readonly clearedKeys: string[] = [];
  closed = false;
  exited = false;
  /** Answers held back until `release`: a cookie read, each cookie write, or the exit Browser.close asks for. */
  holdRead = false;
  holdWrites = false;
  holdExit = false;
  failRead = false;
  private readonly held: (() => void)[] = [];
  private readonly out = new EventEmitter();
  private readonly child = Object.assign(new EventEmitter(), {
    pid: 4094,
    exitCode: null as number | null,
    signalCode: null,
    stdio: [null, null, null, this.input(), this.out],
    kill: () => this.exit(),
  });
  private pages = 0;

  constructor(
    readonly jar: Cookie[],
    private readonly refuses: string[],
  ) {}

  process(): unknown {
    return this.child;
  }

  /** Let every held answer go. */
  release(): void {
    for (const answer of this.held.splice(0)) answer();
  }

  private input(): EventEmitter {
    return Object.assign(new EventEmitter(), {
      write: (text: string) => {
        const message = JSON.parse(text.slice(0, -1)) as Message;
        queueMicrotask(() => this.answer(message));
        return true;
      },
    });
  }

  private send(message: object): void {
    this.out.emit("data", Buffer.from(`${JSON.stringify(message)}\0`));
  }

  private exit(): boolean {
    if (this.exited) return true;
    this.exited = true;
    this.child.exitCode = 0;
    this.child.emit("exit", 0, null);
    this.out.emit("close");
    return true;
  }

  private answer({ id, method, params = {} }: Message): void {
    if (this.exited) return;
    this.asked.push(method);
    if (method === "Browser.close") {
      this.closed = true;
      if (this.holdExit) this.held.push(() => this.exit());
      else this.exit();
      return;
    }
    if (method === "Storage.getCookies") {
      const answer = (): void =>
        this.send(
          this.failRead
            ? { id, error: { code: -32000, message: "Internal error" } }
            : { id, result: { cookies: this.jar } },
        );
      if (this.holdRead) this.held.push(answer);
      else answer();
      return;
    }
    if (method === "Storage.setCookies") {
      const [cookie] = params.cookies as Record<string, unknown>[];
      const write = (): void => this.write(id, cookie ?? {});
      if (this.holdWrites) this.held.push(write);
      else write();
      return;
    }
    if (method === "Storage.clearDataForStorageKey") {
      this.clearedKeys.push(String(params.storageKey));
    }
    let result: object = {};
    if (method === "Browser.getVersion") result = { product: "Chrome/159.0.8154.113" };
    if (method === "Target.createTarget") {
      this.pages += 1;
      const targetId = `page-${this.pages}`;
      this.send({
        method: "Target.attachedToTarget",
        params: {
          sessionId: `session-${targetId}`,
          targetInfo: { targetId, type: "page", url: String(params.url ?? "about:blank") },
          waitingForDebugger: true,
        },
      });
      result = { targetId };
    }
    this.send({ id, result });
  }

  /** A cookie written as Chrome takes it: by its own site, or gone when written as expired. */
  private write(id: number, cookie: Record<string, unknown>): void {
    if (this.refuses.includes(String(cookie.name))) {
      this.send({ id, error: { code: -32602, message: "Invalid cookie fields" } });
      return;
    }
    const domain = String(cookie.domain ?? new URL(String(cookie.url)).hostname);
    const at = this.jar.findIndex(
      (each) => each.name === cookie.name && each.domain === domain && each.path === cookie.path,
    );
    if (at >= 0) this.jar.splice(at, 1);
    if (cookie.expires !== 1) {
      this.written.push(cookie);
      const session = cookie.expires === undefined;
      this.jar.push({
        ...cookie,
        domain,
        path: String(cookie.path),
        ...(session ? { session: true, expires: -1 } : {}),
      } as Cookie);
    }
    this.send({ id, result: {} });
  }
}

/** Each Chrome started, in order, and what Chrome keeps on disk between them. */
let started: Chrome[] = [];
let disk: Cookie[] = [];
/** Cookie names every later start refuses, and whether it holds each cookie write. */
let refuses: string[] = [];
let holdsWrites = false;
let engines: ChromeEngine[] = [];
/** The profile folder of the engine `kept` made last. */
let profile = "";

function kept(): ChromeEngine {
  const dir = scratchDir("chrome-kept-idle-");
  profile = join(dir, "profile");
  const engine = createChromeEngine({
    kept: true,
    executable: () => dir,
    platform: "linux",
    profileDir: profile,
    downloadsDir: join(dir, "downloads"),
    env: () => ({}),
    clipboard: {
      readText: () => "",
      keep: () => undefined,
      clear: () => undefined,
      empty: () => true,
      read: () => ({ text: "", html: "", png: "" }),
      write: () => undefined,
    },
    log: () => undefined,
  });
  engines.push(engine);
  return engine;
}

function browserOpen(
  installedOnly = false,
  checkSignIn?: HostBrowserOpen["proxy"]["checkSignIn"],
): HostBrowserOpen {
  const events: HostPageEvents = {
    onNavigated: () => undefined,
    onLoadFailed: () => undefined,
    onDialog: async () => ({ accept: false }),
    onFileChooser: () => undefined,
    onPicker: () => undefined,
    onPopup: () => undefined,
    onPageError: () => undefined,
    onConsole: () => undefined,
    onNetwork: () => undefined,
    onGone: () => undefined,
    onClosed: () => undefined,
    onAsk: async () => false,
  };
  return {
    ...events,
    viewport: { width: 800, height: 600 },
    proxy: {
      host: "127.0.0.1",
      port: 8123,
      username: "user",
      password: "password",
      ...(checkSignIn ? { checkSignIn } : {}),
    },
    allow: () => true,
    onRefused: () => undefined,
    onDownload: () => undefined,
    ...(installedOnly ? { installedOnly: true } : {}),
  };
}

const LOOK_MS = 100;
async function pass(ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += LOOK_MS) {
    vi.advanceTimersByTime(LOOK_MS);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** A site's cookies in the kept profile's Chrome, as its first browser left them. */
async function closedWith(engine: ChromeEngine, cookies: Cookie[]): Promise<Chrome> {
  const page = await engine.open(browserOpen());
  const chrome = started.at(-1) as Chrome;
  chrome.jar.push(...cookies.map((cookie) => ({ ...cookie })));
  page.close();
  await pass(LOOK_MS);
  return chrome;
}

/** The site's cookies as each restore wrote them: Chrome's reading, its own site's address, no expiry. */
const CLUB_BACK = {
  name: "club",
  value: "member",
  url: "http://localhost/",
  path: "/",
  secure: false,
  httpOnly: false,
  priority: "Medium",
  sourceScheme: "NonSecure",
  sourcePort: 59414,
};
const PRIO_BACK = {
  name: "prio",
  value: "1",
  url: "http://localhost/",
  path: "/",
  secure: false,
  httpOnly: true,
  sameSite: "Lax",
  priority: "High",
  sourceScheme: "NonSecure",
  sourcePort: 59414,
};
const CHIPS_BACK = {
  name: "chips",
  value: "1",
  url: "https://127.0.0.1/",
  path: "/",
  secure: true,
  httpOnly: false,
  sameSite: "None",
  priority: "Medium",
  sourceScheme: "Secure",
  sourcePort: 59414,
  partitionKey: { topLevelSite: "http://localhost", hasCrossSiteAncestor: true },
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  started = [];
  disk = [];
  refuses = [];
  holdsWrites = false;
  engines = [];
  spawn.mockImplementation(() => {
    const chrome = new Chrome(
      disk.map((cookie) => ({ ...cookie })),
      refuses,
    );
    chrome.holdWrites = holdsWrites;
    started.push(chrome);
    const child = chrome.process() as EventEmitter;
    // What Chrome keeps on disk as it exits: the cookies with an expiry.
    child.once("exit", () => {
      disk = chrome.jar.filter((cookie) => cookie.session !== true);
    });
    return child;
  });
});

afterEach(async () => {
  for (const chrome of started) chrome.release();
  await Promise.all(engines.map((engine) => engine.stop()));
  vi.useRealTimers();
  spawn.mockReset();
});

describe("the kept profile's Chrome with no browser open", () => {
  it("stops a minute after its last browser closed, and not before", async () => {
    const engine = kept();
    const chrome = await closedWith(engine, []);
    await pass(MINUTE - 1_000);
    expect(chrome.closed).toBe(false);
    await pass(2_000);
    expect(chrome.closed).toBe(true);
  });

  it("runs on while a browser stays open in it", async () => {
    const engine = kept();
    await engine.open(browserOpen());
    await pass(3 * MINUTE);
    expect(started[0]?.closed).toBe(false);
    expect(started).toHaveLength(1);
  });

  it("runs on under the managed key, whose policy may clear the profile as Chrome closes", async () => {
    const engine = kept();
    const page = await engine.open(browserOpen(true));
    page.close();
    await pass(3 * MINUTE);
    expect(started[0]?.closed).toBe(false);
  });

  it("carries each cookie held only for the session to its next start as Chrome read it, one at a time", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB, PRIO, CHIPS, PERSIST]);
    await pass(MINUTE);
    await engine.open(browserOpen());
    const next = started[1] as Chrome;
    expect(next.written).toEqual([CLUB_BACK, PRIO_BACK, CHIPS_BACK]);
    expect(next.jar.map((cookie) => cookie.name).sort()).toEqual([
      "chips",
      "club",
      "persist",
      "prio",
    ]);
  });

  // The maintainers' review of the outside pull request for #2653: written
  // back, a credentialless frame's cookie took the place of the site's own.
  it("leaves out a cookie in a partition Chrome cannot name, so the site keeps its own", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB, FRAME_CLUB]);
    await pass(MINUTE);
    await engine.open(browserOpen());
    const next = started[1] as Chrome;
    expect(next.written).toEqual([CLUB_BACK]);
    expect(next.jar.map((cookie) => [cookie.name, cookie.value])).toEqual([["club", "member"]]);
  });

  // The same review: a Chrome gone during the restore failed every write.
  it("keeps the cookies for the start after when Chrome goes away while taking them back", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB, PRIO]);
    await pass(MINUTE);
    holdsWrites = true;
    const opening = engine.open(browserOpen());
    await vi.waitFor(() => expect(started[1]?.asked).toContain("Storage.setCookies"));
    holdsWrites = false;
    const next = started[1] as Chrome;
    (next.process() as { kill: () => void }).kill();
    await expect(opening).rejects.toThrow();
    await engine.open(browserOpen());
    expect(started).toHaveLength(3);
    expect(started[2]?.written).toEqual([CLUB_BACK, PRIO_BACK]);
  });

  it("opens with the rest when the next Chrome refuses one cookie, and opens again after", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB, PRIO]);
    await pass(MINUTE);
    refuses.push("club");
    const first = await engine.open(browserOpen());
    expect(started[1]?.written).toEqual([PRIO_BACK]);
    await engine.open(browserOpen());
    first.close();
    expect(started).toHaveLength(2);
  });

  it("runs on when its cookies cannot be read, and stops a minute later once they can", async () => {
    const engine = kept();
    const chrome = await closedWith(engine, [CLUB]);
    chrome.failRead = true;
    await pass(MINUTE + 1_000);
    expect(chrome.closed).toBe(false);
    chrome.failRead = false;
    await pass(MINUTE);
    expect(chrome.closed).toBe(true);
    await engine.open(browserOpen());
    expect(started[1]?.written).toEqual([CLUB_BACK]);
  });

  it("keeps the same Chrome for a browser opened while its cookies are read", async () => {
    const engine = kept();
    const chrome = await closedWith(engine, [CLUB]);
    chrome.holdRead = true;
    await pass(MINUTE);
    expect(chrome.asked).toContain("Storage.getCookies");
    const opening = engine.open(browserOpen());
    await pass(LOOK_MS);
    chrome.release();
    const page = await opening;
    expect(page).toBeDefined();
    await pass(LOOK_MS);
    expect(chrome.closed).toBe(false);
    expect(started).toHaveLength(1);
  });

  it("starts the next Chrome once the last has exited, for a browser opened as it stops", async () => {
    const engine = kept();
    const chrome = await closedWith(engine, [CLUB]);
    chrome.holdExit = true;
    await pass(MINUTE);
    expect(chrome.closed).toBe(true);
    // The start makes the profile folder again just before it waits for the last Chrome's exit.
    rmSync(profile, { recursive: true, force: true });
    const opening = engine.open(browserOpen());
    await vi.waitFor(() => expect(existsSync(profile)).toBe(true));
    await pass(LOOK_MS);
    expect(started).toHaveLength(1);
    chrome.release();
    await opening;
    expect(started).toHaveLength(2);
    expect(started[1]?.written).toEqual([CLUB_BACK]);
  });

  // PR #3096 review (comment 8210068046): main's guard sign-in check (#2235)
  // runs after keptReady writes carried cookies back and empties the carry, so
  // stopping that Chrome immediately must read and carry them first, under the
  // managed key too.
  it.each([false, true])(
    "keeps the carried cookies when the next Chrome fails its guard sign-in check (managed=%s)",
    async (managed) => {
      const engine = kept();
      await closedWith(engine, [CLUB, PRIO, CHIPS]);
      await pass(MINUTE);
      const declined = browserOpen(managed, () => ({
        url: "http://guard.test/",
        answer: () => "unanswered",
        end: () => undefined,
      }));
      await expect(engine.open(declined)).rejects.toMatchObject({ reason: "sign-in-off" });
      await pass(LOOK_MS);
      expect(started).toHaveLength(2);
      expect(started[1]?.written).toEqual([CLUB_BACK, PRIO_BACK, CHIPS_BACK]);
      expect(started[1]?.closed).toBe(true);
      await engine.open(browserOpen(managed));
      expect(started).toHaveLength(3);
      expect(started[2]?.written).toEqual([CLUB_BACK, PRIO_BACK, CHIPS_BACK]);
    },
  );

  it("waits the usual minute before retrying when reading cookies fails on a declined Chrome", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB]);
    await pass(MINUTE);
    const declined = browserOpen(true, () => ({
      url: "http://guard.test/",
      answer: () => {
        (started[1] as Chrome).failRead = true;
        return "unanswered";
      },
      end: () => undefined,
    }));
    await expect(engine.open(declined)).rejects.toMatchObject({ reason: "sign-in-off" });
    const second = started[1] as Chrome;
    await pass(LOOK_MS);
    expect(second.closed).toBe(false);
    const readsAfterFail = second.asked.filter((method) => method === "Storage.getCookies").length;
    expect(readsAfterFail).toBe(1);
    await pass(MINUTE - LOOK_MS * 2);
    expect(second.asked.filter((method) => method === "Storage.getCookies")).toHaveLength(
      readsAfterFail,
    );
    second.failRead = false;
    await pass(LOOK_MS * 3);
    expect(second.closed).toBe(true);
    await engine.open(browserOpen());
    expect(started[2]?.written).toEqual([CLUB_BACK]);
  });
});

describe("Remove with cookies carried", () => {
  const club = (cookies: readonly HostCookie[]): HostCookie[] =>
    cookies.filter((cookie) => cookie.name === "club");

  it("never brings back a cookie Remove took while Chrome was stopped", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB, PRIO]);
    await pass(MINUTE);
    await engine.forget?.(club, [], []);
    await engine.open(browserOpen());
    const next = started.at(-1) as Chrome;
    expect(next.written).toEqual([PRIO_BACK]);
  });

  // The removed cookie is the one being written as Remove comes, or one still
  // to write, which is never written.
  it.each([
    ["being written", [CLUB, PRIO], "club", ["club", "prio"]],
    ["still to write", [PRIO, CLUB], "club", ["prio"]],
    ["partitioned, still to write", [PRIO, CHIPS], "chips", ["prio"]],
  ])(
    "never brings back a cookie Remove took while the next Chrome was taking them back: %s",
    async (_when, cookies, removed, written) => {
      const engine = kept();
      await closedWith(engine, cookies);
      await pass(MINUTE);
      holdsWrites = true;
      const opening = engine.open(browserOpen());
      await vi.waitFor(() => expect(started[1]?.asked).toContain("Storage.setCookies"));
      const next = started[1] as Chrome;
      expect(next.asked.filter((method) => method === "Storage.setCookies")).toHaveLength(1);
      const removing = engine.forget?.(
        (held) => held.filter((cookie) => cookie.name === removed),
        [],
        [],
      );
      await pass(LOOK_MS);
      next.holdWrites = false;
      next.release();
      await Promise.all([opening, removing]);
      expect(next.written.map((cookie) => cookie.name)).toEqual(written);
      expect(next.jar.map((cookie) => cookie.name)).toEqual(["prio"]);
    },
  );

  it("clears what a removed site stored inside a page that only a carried cookie names", async () => {
    const engine = kept();
    await closedWith(engine, [CHIPS]);
    await pass(MINUTE);
    await engine.forget?.(
      (cookies) => cookies.filter((cookie) => cookie.name === "chips"),
      ["https://127.0.0.1"],
      [],
    );
    const next = started.at(-1) as Chrome;
    expect(next.clearedKeys).toContain("https://127.0.0.1/^0http://localhost");
  });

  it("carries nothing after Remove all", async () => {
    const engine = kept();
    await closedWith(engine, [CLUB, PRIO]);
    await pass(MINUTE);
    await engine.forgetAll?.();
    await engine.open(browserOpen());
    expect(started.at(-1)?.written).toEqual([]);
  });
});
