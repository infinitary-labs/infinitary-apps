import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import type { PersonalSnapshot } from "@shared/personal/manifest";
import { budgetTimer } from "./budgets";
import { buildPanelLibrary, PHONE_PANEL_ID } from "./phonePanels";

/**
 * The computer's side of the big-home phone part (docs/ios.md, "The check on a home of real size"): a made-up home the
 * size of the one that froze the Tasks tab, with what the part sends to it and reads of the phone's processes.
 *
 * The sizes are that record's, read for counts and lengths only: 1,715 tasks on the phone's board and 25 open cards,
 * 11 of them put aside with about 449,000 characters of body between them.
 */
export const BIG_HOME = {
  tasks: 1715,
  openCards: 25,
  asideCards: 11,
  asideCharacters: 40_800,
  working: 5,
  panels: 6,
  /** The pace of the captain's crew when their phone ran hot. */
  updatesPerMinute: 70,
} as const;

const LINE =
  "<p>The northern entrance was sounded at low water and the chart shows each depth beside its buoy.</p>\n";
const REPORT =
  "I read the sounding log against the chart, found one depth that differs by a fathom and marked it for the pilot. ";

/** A body of at least `characters` characters, in whole paragraphs. */
const body = (characters: number) => LINE.repeat(Math.ceil(characters / LINE.length));

/** One process of a simulator, with the processor time it has used since it started, in seconds. */
type Process = { pid: number; kind: "app" | "page"; seconds: number };

/** `ps` writes processor time as [[hours:]minutes:]seconds, with hundredths. */
const secondsOf = (time: string) =>
  time.split(":").reduce((all, part) => all * 60 + Number(part), 0);

/** The app and its web pages' processes in one simulator: the children of that simulator's own launchd. */
export function simulatorProcesses(table: string, simulator: string): Process[] {
  const rows = table.split("\n").flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(line);
    return found
      ? [{ pid: Number(found[1]), parent: Number(found[2]), time: found[3]!, command: found[4]! }]
      : [];
  });
  const launchd = rows.find(
    (row) => row.command.includes("launchd_sim") && row.command.includes(simulator),
  );
  if (!launchd)
    throw new Error(`The simulator ${simulator} has no launchd_sim in the process list`);
  return rows.flatMap((row): Process[] => {
    if (row.parent !== launchd.pid) return [];
    const kind = /\/Infinitary\.app\/Infinitary( |$)/.test(row.command)
      ? "app"
      : row.command.includes("com.apple.WebKit.WebContent")
        ? "page"
        : undefined;
    return kind ? [{ pid: row.pid, kind, seconds: secondsOf(row.time) }] : [];
  });
}

/**
 * The share of one core the app and its web pages used between two process lists `seconds` apart, in percent. A
 * process that started between them counts its whole time; one that ended counts nothing.
 */
export function processorShare(before: Process[], after: Process[], seconds: number) {
  const used = { app: 0, page: 0 };
  for (const now of after)
    used[now.kind] += now.seconds - (before.find(({ pid }) => pid === now.pid)?.seconds ?? 0);
  if (!after.some(({ kind }) => kind === "app"))
    throw new Error("The app is not running in the simulator");
  const share = (value: number) => Math.round((value / seconds) * 1000) / 10;
  return {
    percent: share(used.app + used.page),
    app: share(used.app),
    pages: share(used.page),
    pageProcesses: after.filter(({ kind }) => kind === "page").length,
  };
}

const processList = () =>
  execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,time=,command="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

export function phoneBigHome(core: Core, frameLib: { dir: string; pins: Record<string, string> }) {
  const tasks = core.services.tasks;
  const cards = core.services.supervisor.cards;
  const working: string[] = [];
  let pump: ReturnType<typeof setInterval> | undefined;
  let sent = 0;

  const card = (task: { id: string; title: string }, n: number, html: string) => {
    const id = cards.emitCrewmateCard(
      task.id,
      {
        id: `big-card-${n}`,
        title: `Sounding ${n}: pick how the pilots hear of a changed depth`,
        body: html,
        actions: [
          { id: "later", label: "File it for later" },
          { id: "start", label: "Start this fix", default: true },
        ],
      },
      task.title,
      "Opus 5.5",
      "on Mac mini",
    );
    cards.closeOut({ kind: "crewmate", taskId: task.id }, "idle");
    return id;
  };

  const report = (id: string) => {
    const n = ++sent;
    // Reports run from half a kilobyte to a kilobyte, as a crewmate's do.
    const text = `${n}. ${REPORT.repeat(10).slice(0, 500 + ((n * 131) % 600))}`;
    tasks.turns.recordReport(id, { text, summary: `Sounding ${n} is marked for the pilot` });
  };

  const panels = async () => {
    Object.assign(frameLib.pins, (await buildPanelLibrary(frameLib.dir)).pins);
    const fixture = join(process.cwd(), "tests", "fixtures", "phone-panels", PHONE_PANEL_ID);
    const ids = Array.from({ length: BIG_HOME.panels }, (_, n) => `big-tally-${n + 1}`);
    for (const id of ids) {
      const folder = join(core.paths.personalWorkspaceDir, id);
      // Each panel reads the board, and none needs its background work: the part only draws them.
      cpSync(fixture, folder, {
        recursive: true,
        filter: (path) => basename(path) !== "server.ts",
      });
      const manifest = join(folder, "manifest.json");
      writeFileSync(
        manifest,
        JSON.stringify({
          ...JSON.parse(readFileSync(manifest, "utf8")),
          title: `Tally ${id.slice(-1)}`,
        }),
      );
    }
    const built = async () => {
      const snapshot = (await core.dispatch("inf:plugins:personal:list", [])) as PersonalSnapshot;
      return ids.every((id) => snapshot.extensions.find((panel) => panel.id === id)?.frame);
    };
    if (await built()) return;
    await new Promise<void>((resolve, reject) => {
      const off = core.events.subscribe((channel) => {
        if (channel !== "inf:plugins:personal") return;
        void built().then((all) => {
          if (!all) return;
          timer.cancel();
          off();
          resolve();
        });
      });
      const timer = budgetTimer(() => {
        off();
        reject(new Error("The six panels were not built"));
      }, 120_000);
    });
  };

  return {
    /** Fills the home. Call it once, on an emptied stack. */
    async seed() {
      const ids: string[] = [];
      // The home starts with work of its own, which counts toward the board's size.
      const open = { closed: false } as const;
      const own = (await core.dispatch("inf:tasks:board", [open])).tasks.length;
      for (let n = 0; n < BIG_HOME.openCards; n++) {
        const task = seedTask(tasks, {
          id: `big-card-task-${n}`,
          title: `Chart harbour approach ${n} before the storm season`,
          status: "idle",
        });
        const aside = n < BIG_HOME.asideCards;
        const id = card(task, n, aside ? body(BIG_HOME.asideCharacters) : body(1_500));
        if (aside) cards.setMinimized(id, true);
        ids.push(id);
      }
      for (let n = 0; n < BIG_HOME.working; n++) {
        const id = `big-working-${n}`;
        seedTask(tasks, { id, title: `Sound channel ${n} and mark each shoal`, status: "running" });
        working.push(id);
      }
      for (let n = own + BIG_HOME.openCards + BIG_HOME.working; n < BIG_HOME.tasks; n++)
        seedTask(tasks, {
          id: `big-backlog-${n}`,
          title: `Chart sounding ${n} of the outer harbour`,
          status: "queued",
          startPolicy: "on-request",
        });
      // Activity has a day's lines to draw.
      for (let n = 0; n < 100; n++) report(working[n % working.length]!);
      cards.flushBroadcast();
      await panels();
      const board = await core.dispatch("inf:tasks:board", [open]);
      const cardsOpen = await core.dispatch("inf:cards:list", []);
      const aside = cardsOpen.filter((each) => each.minimized);
      return {
        tasks: board.tasks.length,
        cards: cardsOpen.length,
        aside: aside.length,
        asideCharacters: aside.reduce((all, each) => all + each.body.length, 0),
        asideId: ids[0],
        asideTitle: cards.snapshot().find((each) => each.id === ids[0])?.title,
      };
    },
    async command(command: string, request: () => Promise<string>): Promise<unknown> {
      switch (command) {
        case "POST big-home":
          return this.seed();
        case "POST big-home-updates":
          clearInterval(pump);
          sent = 0;
          pump = setInterval(
            () => report(working[sent % working.length]!),
            60_000 / BIG_HOME.updatesPerMinute,
          );
          return { perMinute: BIG_HOME.updatesPerMinute };
        case "POST big-home-quiet":
          clearInterval(pump);
          return { sent };
        // The part's readings, kept in the check's log whether or not it passes.
        case "POST big-home-reading":
          console.log(`big-home reading: ${await request()}`);
          return { ok: true };
        // The Android journey reads its own processor use around this wait.
        case "POST big-home-window": {
          const { seconds } = JSON.parse(await request()) as { seconds: number };
          const first = sent;
          await new Promise((done) => setTimeout(done, seconds * 1000));
          return { updates: sent - first };
        }
        case "POST big-home-processors": {
          const { simulator, seconds } = JSON.parse(await request()) as {
            simulator: string;
            seconds: number;
          };
          const first = sent;
          const before = simulatorProcesses(processList(), simulator);
          const started = performance.now();
          await new Promise((done) => setTimeout(done, seconds * 1000));
          const after = simulatorProcesses(processList(), simulator);
          const over = (performance.now() - started) / 1000;
          return { ...processorShare(before, after, over), updates: sent - first };
        }
        default:
          return undefined;
      }
    },
    close: () => clearInterval(pump),
  };
}
