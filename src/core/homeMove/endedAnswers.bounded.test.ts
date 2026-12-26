import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceView } from "@shared/devices";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { X_DATA_FENCE } from "@shared/x";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { dueRule, OutsideReads, rewriteOutsideData, SavedOutsideData } from "../integrations";
import { X_KEPT } from "../integrations/providers/mcp/xRow";
import { appPathsFor, endedPlacedDir } from "../paths";
import {
  ledgerOfStay,
  loadPlaced,
  type Placed,
  type PlacedHome,
  setAsideEnded,
} from "../placed/placedState";
import { openInMemoryDatabase } from "../storage/db";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { homeSetAsideWords } from "./outsideWordsSetAsideHome";

/**
 * INF-18774, over every walk of up to three steps between a first read on
 * another computer and a pass: "Google or X content past its days, or
 * deleted by the person, also goes from the answers the first mate's
 * computer kept for a conversation on a computer its task has since left".
 * The answers, their folders, the stays, the passes and the replacement in
 * each file are the app's. The visit to a conversation still on its computer
 * is `deleteOutside`'s part for the answers here, with that computer out of
 * reach.
 */

// Real folders and synced files on disk, up to 146 walks a case (docs/test-cohorts/ended-answers.md).
vi.setConfig({ testTimeout: 20_000 });

const DAY = 24 * 60 * 60 * 1000;
const KEPT_DAYS = 30;
const STARTED_AT = Date.UTC(2026, 8, 20, 16, 5);
const COMPUTERS = ["mini", "studio"] as const;

const STEPS = [
  "read",
  "move home",
  "move to the other computer",
  "something opens the answers",
  "an older computer's count sets them aside",
  "the computer leaves the list",
  "the app restarts",
  "16 days pass",
  "delete",
] as const;
type Step = (typeof STEPS)[number];
/** What every walk ends with: whatever was read by then is due. */
const ENDS: Step[][] = [["delete"], ["16 days pass", "16 days pass"]];

const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
let walks = 0;

class Walk {
  readonly wrong: string[] = [];
  private readonly task = `t-${++walks}`;
  private readonly paths = appPathsFor(join(scratchDir("fm-ended-answers-"), "userData"));
  private now = STARTED_AT;
  private deletedAt = 0;
  private readonly readAt = new Map<string, number>();
  /** The calls whose answers the current conversation, asked again in this run, is given. */
  private answerable = new Set<string>();
  /** Those of them a restart still reads: kept since an older computer's count last set some aside. */
  private onDisk = new Set<string>();
  private readonly listed = new Set<string>(COMPUTERS);
  private known = new Map<string, Placed>();
  private reads: OutsideReads;
  private pass: SavedOutsideData;

  constructor() {
    seedTask(tasks, { id: this.task, title: "Answer Lena", status: "running" });
    this.goOn(COMPUTERS[0]);
    this.reads = new OutsideReads(this.paths.integrationsDir);
    this.pass = this.start();
  }

  private get record(): TaskRecord {
    return tasks.get(this.task) as TaskRecord;
  }

  private get on(): string | undefined {
    const { deviceId } = this.record;
    return deviceId && this.listed.has(deviceId) ? deviceId : undefined;
  }

  private get stay(): number {
    return tasks.placement.stayOf(this.task).stay;
  }

  private home(): PlacedHome {
    return { paths: this.paths, now: () => this.now, devices: {} } as PlacedHome;
  }

  private load(deviceId: string): Placed {
    return loadPlaced(this.known, this.task, deviceId, this.home(), () => {}, this.stay);
  }

  private start(): SavedOutsideData {
    const list = () =>
      [...this.listed].map((id): Pick<DeviceView, "id" | "kind"> => ({ id, kind: "work" }));
    return new SavedOutsideData({
      paths: this.paths,
      reads: this.reads,
      task: (id) => tasks.get(id),
      tasks: () => [this.record],
      kept: () => [
        { label: GOOGLE_DATA_FENCE, ...GOOGLE_DATA_KEPT },
        { label: X_DATA_FENCE, ...X_KEPT },
      ],
      legacy: () => [],
      claudeConfigDirs: () => [],
      firstmateClaudeSessions: () => [],
      conversations: { busy: () => false, release: async () => true, held: () => false },
      placed: async ({ deviceId }, due) => {
        if (!deviceId || !this.listed.has(deviceId)) return "gone";
        const { ledger } = this.load(deviceId);
        const rule = dueRule(due.kinds);
        await ledger.rewriteCalls((file) => rewriteOutsideData(file, rule, due.legacy));
        return { computer: deviceId, until: "reach" };
      },
      setAside: homeSetAsideWords(
        this.paths,
        {
          inReach: () => false,
          version: () => undefined,
          ask: () => Promise.reject(new Error("Out of reach.")),
        },
        { list, knowsComputers: () => true },
        () => this.now,
        { terminalFolder: () => "/no-claude-client/.claude" },
        tasks,
        {
          setAsideEnded: (ids) =>
            setAsideEnded(
              ids,
              this.known,
              this.home(),
              (id) => tasks.placement.stayOf(id).stay,
              () => {},
            ),
        },
      ),
      runs: { rewrite: () => 0 },
      inbox: { rewrite: () => 0 },
      now: () => this.now,
      log: () => {},
    });
  }

  private goOn(deviceId: string | null): void {
    tasks.placement.setDevice(this.task, deviceId);
    tasks.starts.beginStay(this.task, deviceId);
    this.answerable = new Set();
    this.onDisk = new Set();
  }

  /** Takes `step`, or answers that it cannot happen from here. */
  async take(step: Step): Promise<boolean> {
    this.now += 60_000;
    const { on } = this;
    if (step === "read") {
      if (!on) return false;
      await this.read(on);
    } else if (step === "move home") {
      if (!this.record.deviceId) return false;
      this.goOn(null);
    } else if (step === "move to the other computer") {
      const to = COMPUTERS.find((id) => id !== this.record.deviceId && this.listed.has(id));
      if (!to) return false;
      this.goOn(to);
    } else if (step === "something opens the answers") {
      ledgerOfStay(this.task, this.stay, this.home(), () => {}, this.known.get(this.task)?.ledger);
    } else if (step === "an older computer's count sets them aside") {
      if (!on) return false;
      this.load(on).ledger.setAside(endedPlacedDir(this.paths, this.task, this.now));
      this.onDisk = new Set();
    } else if (step === "the computer leaves the list") {
      if (!on) return false;
      this.listed.delete(on);
    } else if (step === "the app restarts") {
      this.known = new Map();
      this.reads = new OutsideReads(this.paths.integrationsDir);
      this.pass = this.start();
      this.answerable = new Set(this.onDisk);
    } else if (step === "16 days pass") {
      this.now += 16 * DAY;
      await this.pass.sweep();
    } else {
      this.deletedAt = this.now;
      await this.pass.deleteNow();
    }
    this.checkHeld(step);
    await this.checkAskedAgain(step);
    return true;
  }

  private async read(deviceId: string): Promise<void> {
    const name = `words-${this.readAt.size + 1}`;
    const label = this.readAt.size % 2 === 0 ? GOOGLE_DATA_FENCE : X_DATA_FENCE;
    const text = fencedAnswer(`${name} from Lena`, {
      label,
      value: "0123456789abcdef",
      at: this.now,
    });
    this.reads.note(this.task, this.now);
    await this.load(deviceId).ledger.keep({
      callId: name,
      channel: "inf:work:use-integration",
      after: this.readAt.size,
      answer: { text },
    });
    this.readAt.set(name, this.now);
    this.answerable.add(name);
    this.onDisk.add(name);
  }

  private due(name: string): boolean {
    const at = this.readAt.get(name) ?? 0;
    return at <= this.deletedAt || at + KEPT_DAYS * DAY < this.now;
  }

  /** Every word due by now is in no kept answer, and every other one still is. */
  private checkHeld(step: string): void {
    const dir = join(this.paths.crewmatesDir, this.task);
    const text = readdirSync(dir)
      .map((name) => join(dir, name, "calls.jsonl"))
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, "utf8"))
      .join("");
    for (const name of this.readAt.keys())
      if (text.includes(`${name} from Lena`) === this.due(name))
        this.wrong.push(`${step}: ${name} ${this.due(name) ? "is still kept" : "went early"}`);
  }

  /** A call asked again is answered with what was kept, its due words replaced, never done again. */
  private async checkAskedAgain(step: string): Promise<void> {
    // Asked of none, so that a walk also reaches a pass with the answers of a stay nothing opened.
    if (!this.on || this.answerable.size === 0) return;
    const { ledger } = this.load(this.on);
    for (const name of this.answerable) {
      const line = await ledger.answered(name)?.catch(() => undefined);
      if (line?.callId !== name) this.wrong.push(`${step}: ${name} asked again is not answered`);
      else if (JSON.stringify(line).includes(`${name} from Lena`) === this.due(name))
        this.wrong.push(`${step}: ${name} asked again is answered as before`);
    }
  }
}

/** Every walk of up to `length` steps after `first`, less those taking one step twice running. */
function walksFrom(first: Step, length: number): Step[][] {
  if (length === 0) return [[first]];
  const shorter = walksFrom(first, length - 1);
  const longest = shorter.filter((walk) => walk.length === length);
  return [
    ...shorter,
    ...longest.flatMap((walk) =>
      STEPS.filter((step) => step !== walk.at(-1)).map((step) => [...walk, step]),
    ),
  ];
}

it.each(STEPS)(
  "keeps no due word in any answer kept here, and still answers each call asked again, first after the read: %s",
  async (first) => {
    const wrong: unknown[] = [];
    let taken = 0;
    const impossible = new Set<string>();
    for (const middle of walksFrom(first, 2))
      for (const end of ENDS) {
        const steps: Step[] = ["read", ...middle, ...end];
        if (steps.some((_, index) => impossible.has(steps.slice(0, index + 1).join()))) continue;
        const walk = new Walk();
        let possible = true;
        for (const [index, step] of steps.entries()) {
          possible = await walk.take(step);
          if (possible) continue;
          impossible.add(steps.slice(0, index + 1).join());
          break;
        }
        if (!possible) continue;
        taken += 1;
        if (walk.wrong.length > 0) wrong.push({ steps, wrong: walk.wrong });
      }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(taken).toBeGreaterThan(0);
  },
);
