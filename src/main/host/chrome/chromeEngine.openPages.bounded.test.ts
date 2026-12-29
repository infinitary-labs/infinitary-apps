import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { HostBrowserOpen, HostBrowserPage, HostPageEvents } from "@core/host";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { type ChromeEngine, type ChromeEngineOptions, createChromeEngine } from "./chromeEngine";

// Intent: outside issue #2122's Hide task browsers (docs/task-browser.md, "Hidden task browsers"):
// "The kept profile's Chrome, which stays up with no page open, starts again for the next browser
// once the setting changed and no page is open in it."
//
// The rule, in one sentence: whatever order task browsers open and close, sites are signed out and
// Hide task browsers changes, a change never closes a page that is open or opening, and a browser
// opened while nothing else is open or under way starts the way the setting says. Each page also
// says truly whether its Chrome is hidden, which is how the crewmate hears why Google refused it
// ("Google's sign-in").
//
// Bounded check: every order of up to three opens and sign-outs, each with the setting on or off,
// on the real engine and its real pipe, with each of Chrome's slow answers (its start, the kept
// profile's preparation, a new page, the cookies a sign-out reads) and each page's close falling
// anywhere between them. Only orders where a step is still to come are gone on with, since a close
// after the last step can end nothing: 9,088 orders. A bounded check rather than a spec check, though the rule is
// about orders: every order runs on the real engine, so no written copy of it stands between.
// Not reached: a real Chrome, a fourth open or sign-out, a start under an organization's policy, a
// Chrome that crashes or is slow to exit, Remove all, and answers past the engine's time limits.

/** One Chrome the engine started: the way it started, and whether it was told to stop. */
type Started = { hidden: boolean; stopped: boolean };

const chromes = vi.hoisted(() => ({ spawn: (_args: readonly string[]): unknown => undefined }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (_program: string, args: readonly string[]) => chromes.spawn(args),
}));

// A real disk answers in its own time, which would let one order run as another.
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  mkdir: async () => undefined,
  rm: async () => undefined,
}));

/** Chrome's answers that take long enough for another step to fall before them. */
const SLOW = new Set([
  "Browser.getVersion",
  "Browser.setDownloadBehavior",
  "Target.createTarget",
  "Storage.getCookies",
]);

const BEGINS = ["open shown", "open hidden", "sign out shown", "sign out hidden"] as const;
type Step = (typeof BEGINS)[number] | `answer ${string}` | `close ${number}`;

/** How many opens and sign-outs one order holds. */
const MOST = 3;

beforeEach(() => {
  // The engine's time limits never pass, however busy the computer is.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Every answer already on its way arrives, and what the engine does with it is done. */
async function settle(world: { traffic: number }): Promise<void> {
  for (let quiet = 0, seen = world.traffic; quiet < 3; ) {
    await new Promise((resolve) => setImmediate(resolve));
    quiet = seen === world.traffic ? quiet + 1 : 0;
    seen = world.traffic;
  }
}

/** Runs one order on a new engine, checking the rule after each step, and answers what can come next. */
async function run(profileDir: string, order: readonly Step[]): Promise<Step[]> {
  const world = { traffic: 0 };
  const started: Started[] = [];
  const held = new Map<string, () => void>();
  let targets = 0;

  chromes.spawn = (args) => {
    const number = started.length;
    const chrome: Started = { hidden: args.includes("--headless=new"), stopped: false };
    started.push(chrome);
    const [commands, answers] = [new PassThrough(), new PassThrough()];
    const child = Object.assign(new EventEmitter(), {
      stdio: [null, null, null, commands, answers],
      exitCode: null as number | null,
      signalCode: null,
      kill: () => undefined,
    });
    const say = (message: Record<string, unknown>) => {
      world.traffic += 1;
      answers.write(`${JSON.stringify(message)}\0`);
    };
    const attach = (url: string) => {
      const targetId = `${number}-${++targets}`;
      say({
        method: "Target.attachedToTarget",
        params: { sessionId: `s${targetId}`, targetInfo: { targetId, type: "page", url } },
      });
      return targetId;
    };
    const answer = (id: number, method: string, params: Record<string, unknown>) => {
      if (chrome.stopped) return;
      if (method === "Browser.getVersion")
        say({ id, result: { product: `Chrome/156.0.0.${number}` } });
      else if (method === "Target.createTarget")
        say({ id, result: { targetId: attach(String(params.url)) } });
      else if (method === "Storage.getCookies") say({ id, result: { cookies: [] } });
      else say({ id, result: {} });
    };
    commands.on("data", (chunk: Buffer) => {
      for (const text of chunk.toString("utf8").split("\0").filter(Boolean)) {
        world.traffic += 1;
        const { id, method, params } = JSON.parse(text);
        if (method === "Browser.close") {
          chrome.stopped = true;
          child.exitCode = 0;
          child.emit("exit", 0, null);
        } else if (SLOW.has(method)) {
          held.set(`${number}.${id} ${method}`, () => answer(id, method, params));
        } else answer(id, method, params);
      }
    });
    return child;
  };

  const engine: ChromeEngine = createChromeEngine({
    kept: true,
    executable: () => "/stand-in/chrome",
    profileDir,
    downloadsDir: profileDir,
    // Chrome on Linux has no window whatever the setting, so a change never restarts it there.
    platform: "win32",
    env: () => ({}),
    log: () => undefined,
  } as unknown as ChromeEngineOptions);

  let begun = 0;
  let underWay = 0;
  const wrong: string[] = [];
  const open = new Map<number, { page: HostBrowserPage; chrome: Started | undefined }>();

  const begin = (step: (typeof BEGINS)[number]) => {
    const own = begun++;
    const hidden = step.endsWith("hidden");
    const alone = underWay === 0 && open.size === 0;
    underWay += 1;
    if (step.startsWith("sign out")) {
      // Whether the sign-out itself goes through is not this rule's: only what it does to pages.
      const ends = () => {
        underWay -= 1;
      };
      engine.forget?.((cookies) => [...cookies], [], hidden).then(ends, ends);
      return;
    }
    const events = new Proxy(
      { onGone: (reason: string) => wrong.push(`page ${own} was closed: ${reason}`) },
      { get: (heard, name) => Reflect.get(heard, name) ?? (() => undefined) },
    ) as unknown as HostPageEvents;
    const input = Object.assign(events, {
      proxy: { host: "127.0.0.1", port: 8123 },
      viewport: { width: 1280, height: 800 },
      hidden,
    }) as unknown as HostBrowserOpen;
    engine.open(input).then(
      (page) => {
        underWay -= 1;
        const by = page.engine;
        const chrome =
          by && by.kind !== "built-in" ? started[Number(by.version.split(".").at(-1))] : undefined;
        open.set(own, { page, chrome });
        if ((by?.kind !== "built-in" && by?.hidden === true) !== chrome?.hidden)
          wrong.push(`browser ${own} says wrongly whether its Chrome is hidden`);
        if (alone && chrome?.hidden !== hidden)
          wrong.push(`browser ${own} opened alone with the setting's old answer`);
      },
      (error: unknown) => {
        underWay -= 1;
        wrong.push(`browser ${own} was closed as it opened: ${String(error)}`);
      },
    );
  };

  for (const step of order) {
    if (step.startsWith("answer ")) {
      const name = step.slice("answer ".length);
      held.get(name)?.();
      held.delete(name);
    } else if (step.startsWith("close ")) {
      const own = Number(step.slice("close ".length));
      open.get(own)?.page.close();
      open.delete(own);
    } else begin(step as (typeof BEGINS)[number]);
    await settle(world);
    for (const [own, { chrome }] of open)
      if (chrome?.stopped !== false) wrong.push(`page ${own}'s Chrome was stopped`);
    expect(wrong, order.join(", ")).toEqual([]);
  }
  vi.clearAllTimers();

  const answers = [...held.keys()]
    .filter((name) => !started[Number(name.split(".")[0])]?.stopped)
    .map((name): Step => `answer ${name}`);
  if (begun === MOST && answers.length === 0) {
    // Nothing is left to wait for, so an open still under way would never end.
    expect(underWay, order.join(", ")).toBe(0);
    return [];
  }
  return [
    ...answers,
    ...[...open.keys()].map((own): Step => `close ${own}`),
    ...(begun < MOST ? BEGINS : []),
  ];
}

it("never closes an open page when Hide task browsers changes, in every order of three opens and sign-outs", async () => {
  const profileDir = scratchDir("open-pages-");
  const from = async (order: Step[]): Promise<void> => {
    for (const step of await run(profileDir, order)) await from([...order, step]);
  };
  await from([]);
}, 120_000);
