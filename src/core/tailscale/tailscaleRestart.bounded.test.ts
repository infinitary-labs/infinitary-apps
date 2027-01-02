import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { UNMANAGED } from "@shared/managedPolicy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createClientTailscaleDialer } from "./clientDialer";
import { startHomeTailscale } from "./homeTailscale";
import { TailscaleService, writeTailscaleEnabledFile } from "./tailscaleService";

/**
 * Formal verification (bounded check), from INF-19708's goal: a person away
 * from home may reach the first mate's computer only over built-in Tailscale,
 * so a helper that ends must not leave them out, nor run against the person's
 * switch or their administrator's policy.
 *
 * The rule: whatever order the switch, the policy, the helper's own ends and
 * refusals, and the passing of time come in, built-in Tailscale that is on and
 * allowed runs one helper again within the longest wait, and otherwise runs
 * none and starts none.
 *
 * The real service runs every order; only the helper process and the clock
 * stand in.
 */

const spawned = vi.hoisted(() => ({ spawn: (): unknown => undefined }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: () => spawned.spawn(),
}));

/** The helper's side of the process: alive until it ends, told once asked to stop. */
class Helper extends EventEmitter {
  alive = true;
  told = false;
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  private startId: string | undefined;

  constructor(private readonly answersAtOnce: () => boolean) {
    super();
  }

  readonly stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write: (line: string) => {
      const { cmd, id } = JSON.parse(line) as { cmd: string; id?: string };
      if (cmd === "start") {
        this.startId = id;
        if (this.answersAtOnce()) this.ready();
      } else if (cmd === "stop") {
        this.told = true;
        setTimeout(() => this.end(0), 100);
      }
    },
    end: () => {},
  });

  private say(event: Record<string, unknown>): void {
    if (this.alive) this.stdout.write(`${JSON.stringify(event)}\n`);
  }

  /** Answers its start, once: a start already answered has nothing more to hear. */
  private answer(event: Record<string, unknown>): void {
    if (this.startId === undefined) return;
    this.say({ ...event, id: this.startId });
    this.startId = undefined;
  }

  ready(): void {
    this.answer({ event: "ready", dialAddr: "127.0.0.1:9" });
    this.say({ event: "status", backendState: "Running", tailscaleIPs: ["100.64.0.42"] });
  }

  refuse(): void {
    this.answer({ event: "error", message: "start tsnet: permission denied" });
  }

  end(code: number): void {
    if (!this.alive) return;
    this.alive = false;
    this.exitCode = code;
    this.stdin.writable = false;
    this.emit("exit", code, null);
  }

  kill(): boolean {
    this.told = true;
    this.end(137);
    return true;
  }
}

/** Lets every promise and stream the last event started run on; the clock stands still. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((next) => setImmediate(next));
}

/** Lets `ms` go by, settling before each timer as real time would. */
async function pass(ms: number): Promise<void> {
  let over = false;
  setTimeout(() => {
    over = true;
  }, ms);
  while (!over) {
    await settle();
    vi.advanceTimersToNextTimer();
  }
  await settle();
}

class Computer {
  readonly helpers: Helper[] = [];
  /** What the person and their administrator last said, which the rule is read against. */
  on = false;
  allowed = true;
  healthy = false;
  mostAtOnce = 0;
  private saved = false;
  readonly service: TailscaleService;

  constructor(userDataDir: string) {
    spawned.spawn = () => {
      const helper = new Helper(() => this.healthy);
      this.helpers.push(helper);
      this.mostAtOnce = Math.max(this.mostAtOnce, this.running().length);
      return helper;
    };
    this.service = new TailscaleService({
      userDataDir,
      binaryPath: "/infinitary-tailscale",
      listenPort: 0,
      computerName: () => "Studio",
      remoteAccessDisabled: () => !this.allowed,
      readEnabled: () => this.saved,
      writeEnabled: (enabled) => {
        this.saved = enabled;
      },
    });
  }

  running(): Helper[] {
    return this.helpers.filter((helper) => helper.alive && !helper.told);
  }

  press(on: boolean): void {
    // Under a policy that forbids it, the switch is refused and stays as it was.
    if (this.allowed) this.on = on;
    void this.service.setEnabled(on).catch(() => {});
  }

  rule(allowed: boolean): void {
    this.allowed = allowed;
    void this.service.policyChanged();
  }
}

const EVENTS = {
  "switched on": (c: Computer) => c.press(true),
  "switched off": (c: Computer) => c.press(false),
  "the helper ends": (c: Computer) => c.running()[0]?.end(2),
  "the helper is ready": (c: Computer) => c.running()[0]?.ready(),
  "the helper cannot start": (c: Computer) => c.running()[0]?.refuse(),
  "the policy forbids it": (c: Computer) => c.rule(false),
  "the policy allows it": (c: Computer) => c.rule(true),
  "a minute passes": () => pass(60_000),
} satisfies Record<string, (c: Computer) => void | Promise<void>>;
type Event = keyof typeof EVENTS;
const NAMES = Object.keys(EVENTS) as Event[];

/** Every order of `length` events. */
function* orders(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of orders(length - 1)) for (const name of NAMES) yield [...rest, name];
}

/** What the service gives a helper to stop before it ends it. */
const STOP_MS = 2_000;
/** The 10 s a start may take to answer, its stop, then the longest wait, a minute. */
const LONGEST_MS = 10_000 + STOP_MS + 60_000;

describe("built-in Tailscale's helper over every order of events (bounded check)", () => {
  let dir: string;
  beforeEach(() => {
    dir = scratchDir("tailscale-restart-");
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function broken(order: Event[], backToBack: boolean, fromRunning: boolean) {
    const computer = new Computer(dir);
    const { service } = computer;
    if (fromRunning) {
      computer.press(true);
      await settle();
      computer.running()[0]?.ready();
      await settle();
    }
    const faults: string[] = [];
    for (const name of order) {
      await EVENTS[name](computer);
      if (!backToBack) await settle();
      if (!backToBack && !(computer.on && computer.allowed) && computer.running().length > 0)
        faults.push(`runs a helper after "${name}"`);
    }
    computer.healthy = true;
    await pass(LONGEST_MS);
    const wanted = computer.on && computer.allowed;
    const found = {
      running: computer.running().length,
      state: service.status().state,
      targets: service.targets(47623),
    };
    const expected = wanted
      ? { running: 1, state: "running", targets: ["100.64.0.42:47623"] }
      : { running: 0, state: "off", targets: [] };
    if (JSON.stringify(found) !== JSON.stringify(expected))
      faults.push(`${wanted ? "on" : "off"}, but ${JSON.stringify(found)}`);
    if (computer.mostAtOnce > 1) faults.push(`${computer.mostAtOnce} helpers at once`);

    computer.running()[0]?.end(2);
    const started = computer.helpers.length;
    void service.close();
    await pass(STOP_MS);
    if (vi.getTimerCount() > 0) faults.push("still waits to start a helper after the app closed");
    await pass(LONGEST_MS);
    if (computer.helpers.length > started) faults.push("starts a helper after the app closed");
    return faults.map(
      (fault) =>
        `${fromRunning ? "running" : "off"}, then ${order.join(", ")}${backToBack ? " at once" : ""}: ${fault}`,
    );
  }

  it.each([
    { length: 1, backToBack: false },
    { length: 2, backToBack: false },
    { length: 3, backToBack: false },
    { length: 2, backToBack: true },
    { length: 3, backToBack: true },
  ])(
    "on and allowed it runs one helper again, else none: every order of $length events, back to back: $backToBack",
    async ({ length, backToBack }) => {
      const faults: string[] = [];
      let tried = 0;
      for (const fromRunning of [false, true])
        for (const order of orders(length)) {
          tried += 1;
          faults.push(...(await broken(order, backToBack, fromRunning)));
        }
      expect(tried).toBe(2 * 8 ** length);
      expect(faults).toEqual([]);
    },
    30_000,
  );

  it("waits longer after each try in a row, and from the first wait again once a helper ran a minute", async () => {
    const computer = new Computer(dir);
    computer.press(true);
    await settle();
    /** The seconds until the helper that just ended is followed by another. */
    const secondsToNext = async () => {
      const started = computer.helpers.length;
      computer.running()[0]?.end(2);
      let seconds = 0;
      while (computer.helpers.length === started && seconds < 600) {
        await pass(1_000);
        seconds += 1;
      }
      return seconds;
    };
    const waits: number[] = [];
    for (let tries = 0; tries < 7; tries += 1) waits.push(await secondsToNext());
    expect(waits).toEqual([1, 2, 5, 15, 30, 60, 60]);

    computer.running()[0]?.ready();
    await pass(60_000);
    expect(await secondsToNext()).toBe(1);
  });

  it("tries again when the helper's program cannot be run, as while an update replaces it", async () => {
    const computer = new Computer(dir);
    computer.healthy = true;
    const spawn = spawned.spawn;
    spawned.spawn = () => {
      throw Object.assign(new Error("spawn Unknown system error -88"), { errno: -88 });
    };
    computer.press(true);
    await settle();
    expect(computer.service.status()).toMatchObject({
      state: "error",
      error: "spawn Unknown system error -88",
    });
    spawned.spawn = spawn;
    await pass(1_000);
    expect(computer.service.status().state).toBe("running");
  });
});

/** An installed app's resources folder, and the writing of the helper into it, as an installer does. */
function installedApp() {
  const resourcesDir = scratchDir("tailscale-late-app-");
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const folder = join(resourcesDir, "tailscale", `${process.platform}-${arch}`);
  const name = process.platform === "win32" ? "infinitary-tailscale.exe" : "infinitary-tailscale";
  return {
    location: { packaged: true, resourcesDir },
    writeHelper: () => {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, name), "", { mode: 0o755 });
    },
  };
}

// An update on Windows can start the app before its installer has written the helper.
describe("built-in Tailscale whose helper is written after the app started", () => {
  const helpers: Helper[] = [];
  const running = () => helpers.filter((helper) => helper.alive && !helper.told);
  const closers: (() => Promise<void>)[] = [];

  beforeEach(() => {
    helpers.length = 0;
    spawned.spawn = () => {
      const helper = new Helper(() => true);
      helpers.push(helper);
      return helper;
    };
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
  });
  afterEach(async () => {
    const closing = closers.splice(0).map((close) => close());
    await pass(STOP_MS);
    await Promise.all(closing);
    vi.useRealTimers();
  });

  /** The first mate's computer as its app starts, with the switch as it was left. */
  function startedHome(
    app: ReturnType<typeof installedApp>,
    on: boolean,
    {
      policy = { current: () => UNMANAGED, subscribe: () => () => {} },
      lookedFor = () => {},
    }: {
      policy?: Parameters<typeof startHomeTailscale>[0]["policy"];
      lookedFor?: () => void;
    } = {},
  ) {
    const userData = scratchDir("tailscale-late-home-");
    writeTailscaleEnabledFile(userData, on);
    const { tailscale } = startHomeTailscale({
      policy,
      paths: { userData },
      // Read once for every look for the helper.
      host: {
        get app() {
          lookedFor();
          return app.location;
        },
      },
      devices: { port: 47623, offerTailscale: () => {}, notifyAddressesChanged: () => {} },
      computerName: () => "Studio",
      emit: () => {},
    });
    closers.push(() => tailscale.close());
    return tailscale;
  }

  it("runs it on the first mate's computer without the app starting again", async () => {
    const app = installedApp();
    const tailscale = startedHome(app, true);
    await pass(14_000);
    expect(tailscale.status()).toMatchObject({ available: false, state: "error" });
    expect(helpers).toHaveLength(0);

    app.writeHelper();
    await pass(60_000);
    expect(tailscale.status()).toMatchObject({ available: true, state: "running" });
    expect(running()).toHaveLength(1);
  });

  it.each([
    ["a controlling computer", false],
    ["a computer that runs work", true],
  ])("runs it on %s without the app starting again", async (_computer, work) => {
    const app = installedApp();
    const userDataDir = scratchDir("tailscale-late-client-");
    writeTailscaleEnabledFile(userDataDir, true);
    const dialer = createClientTailscaleDialer({
      userDataDir,
      binaryLocation: app.location,
      computerName: () => "Studio",
      preferExistingProxy: work,
    });
    closers.push(() => dialer.close());
    await dialer.startIfEnabled();
    await pass(14_000);
    expect(helpers).toHaveLength(0);

    app.writeHelper();
    await pass(60_000);
    expect(dialer.status()).toMatchObject({ available: true, state: "running" });
    expect(running()).toHaveLength(1);
  });

  it("lets a switch that was off be turned on once the helper is there", async () => {
    const app = installedApp();
    const tailscale = startedHome(app, false);
    await pass(14_000);
    expect(tailscale.status()).toMatchObject({ available: false, state: "off" });

    app.writeHelper();
    // Settings reads this when it opens, and its switch stays disabled while unavailable.
    expect(tailscale.status()).toMatchObject({ available: true, state: "off" });
    await tailscale.setEnabled(true);
    await settle();
    expect(tailscale.status().state).toBe("running");
    expect(running()).toHaveLength(1);
  });

  // A window's and a work computer's dial is refused while the status says there is no helper.
  it("counts a helper written while it was being switched on as there from that start", async () => {
    spawned.spawn = () => {
      const helper = new Helper(() => false);
      helpers.push(helper);
      return helper;
    };
    const app = installedApp();
    const tailscale = startedHome(app, false);
    // Lands between the look that publishes the switch and the look that runs the helper.
    tailscale.subscribe((status) => {
      if (status.state === "starting") app.writeHelper();
    });
    void tailscale.setEnabled(true).catch(() => {});
    await settle();
    expect(running()).toHaveLength(1);
    expect(tailscale.status()).toMatchObject({ available: true, state: "starting" });
  });

  it.each(["turning it off", "denying remote access"] as const)(
    "looks for a missing helper only after each retry wait, until %s ends the wait",
    async (ending) => {
      const app = installedApp();
      const began = performance.now();
      const looks: number[] = [];
      let policy = UNMANAGED;
      let policyChanged = () => {};
      const tailscale = startedHome(app, true, {
        policy: {
          current: () => policy,
          subscribe: (listener) => {
            policyChanged = () => listener(policy);
            return () => {};
          },
        },
        lookedFor: () => looks.push(performance.now() - began),
      });
      await pass(3 * 60_000);
      // The waits of 1, 2, 5, 15 and 30 seconds, then a minute each.
      expect([...new Set(looks)]).toEqual([
        0, 1_000, 3_000, 8_000, 23_000, 53_000, 113_000, 173_000,
      ]);
      expect(helpers).toHaveLength(0);

      if (ending === "turning it off") await tailscale.setEnabled(false);
      else {
        policy = {
          ...UNMANAGED,
          effective: { ...UNMANAGED.effective, disableRemoteAccess: true },
        };
        policyChanged();
      }
      await settle();
      // The wait itself is cancelled, not only refused when it ends.
      expect(vi.getTimerCount()).toBe(0);
      const looked = looks.length;
      app.writeHelper();
      await pass(10 * 60_000);
      expect(looks).toHaveLength(looked);
      expect(helpers).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
