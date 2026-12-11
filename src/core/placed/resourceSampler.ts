import { randomUUID } from "node:crypto";
import { type CpuInfo, cpus } from "node:os";
import { clearTimeout, setTimeout } from "node:timers";
import { setTimeout as wait } from "node:timers/promises";
import type { DiskObservation, DiskReceipt } from "@shared/diskResources";
import {
  type FseventsdReading,
  RESOURCE_MAX_SAMPLE_MS,
  RESOURCE_SAMPLE_MS,
  type ResourceMemory,
  type ResourceObservation,
  validResourceMemory,
} from "@shared/resources";
import { hostPlatform } from "../platform";
import type { Repeat } from "../restClock";
import { DiskBrake } from "./diskBrake";
import type { DiskTaskFolders } from "./diskFolders";
import type { VolumeRead } from "./diskVolumes";
import { DiskWatch, type DiskWatchOptions } from "./diskWatch";
import {
  ProcessAttribution,
  type ProcessPass,
  type ProcessReading,
  processResources,
} from "./processResources";
import { processRoots } from "./processRoots";
import {
  ATTRIBUTION_BUDGET_MS,
  ATTRIBUTION_DEADLINE_MS,
  type ProcessBounds,
  type ProcessWindow,
  processWindow,
} from "./resourceAttribution";

export type { ProcessWindow } from "./resourceAttribution";

import { folderOwners, readWorkingFolders } from "./workingFolders";

export type CpuWindow = { epoch: string; start: number; end: number };

async function beforeCutoff<T>(promise: Promise<T>, cutoff: number): Promise<T | undefined> {
  const remaining = cutoff - performance.now();
  if (remaining <= 0) return undefined;
  let timer: ReturnType<typeof setTimeout> | number | undefined;
  const timedOut = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, remaining);
  });
  try {
    const result = await Promise.race([promise, timedOut]);
    return performance.now() <= cutoff ? result : undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type ResourceSamplerOptions = {
  /** The host supplies memory facts; core never reaches into Electron. A Mac read is async. */
  memory?: () => ResourceMemory | null | Promise<ResourceMemory | null>;
  cpus?: () => CpuInfo[];
  /** A pass carries when it began and ended, which the process window is measured from. */
  processes?: () => Promise<ProcessPass>;
  folderAttribution?: (
    rows: ProcessReading[],
    tasks: readonly DiskTaskFolders[],
    folders?: ReadonlyMap<number, string>,
  ) => Promise<Map<number, string>>;
  fseventsd?: () => Promise<FseventsdReading | undefined>;
  /** Monotonic, so a clock correction cannot make an old reading new. */
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
  disk?: DiskWatchOptions;
  /** The clock the disk pause scan repeats on: the rest clock in the app, deadlines of its own unless told. */
  repeat?: Repeat;
  /** Local owners reuse this completed window; process metadata never crosses the connection. */
  observed?: (
    observation: ResourceObservation,
    processes: ProcessReading[] | null,
    started: number,
    window?: ProcessWindow,
    cpuWindow?: CpuWindow,
    processBounds?: ProcessBounds,
  ) => void;
};

/** Shared resource windows and disk history for the home and work mode. */
export class ResourceSampler {
  private readonly epoch = randomUUID();
  private sequence = 0;
  private readonly attribution = new ProcessAttribution();
  private readonly diskAttribution = new ProcessAttribution();
  private readonly disk: DiskWatch | undefined;
  private readonly brake?: DiskBrake;
  private pending: Promise<ResourceObservation> | undefined;
  private lastProcesses: ProcessReading[] | null = null;
  private processWindow: ProcessWindow | undefined;
  private cpuWindow: CpuWindow | undefined;
  private processBounds: ProcessBounds | undefined;
  private rawPending: Promise<ProcessPass | undefined> | undefined;
  private foldersPending: Promise<Map<number, string> | undefined> | undefined;
  private pairedMemoryPending:
    | Promise<{ memory: ResourceMemory | null; started: number; ended: number }>
    | undefined;
  private generation = 0;
  private processBaseline: ProcessPass | undefined;
  private baseline: { cpus: CpuInfo[]; at: number } | undefined;

  constructor(private readonly options: ResourceSamplerOptions = {}) {
    const disk = options.disk;
    const watch = disk ? new DiskWatch(disk) : undefined;
    this.disk = watch;
    // Mac only. A pause needs every open writer of the file, and on Linux a program
    // that refuses to list its open files leaves that inventory incomplete.
    if (disk?.pauses && watch && hostPlatform() === "darwin") {
      this.brake = new DiskBrake({ pauses: disk.pauses, tasks: () => this.diskTasks() });
      const attribution = new ProcessAttribution();
      // The watch's reader: a pause scan and a warning reading at the same moment share one round.
      this.brake.start(
        () => watch.space(this.diskTasks()),
        async () => {
          const tasks = this.diskTasks();
          const pass = await options.processes?.();
          const processes = pass?.rows ?? [];
          return {
            processes,
            owners: attribution.owners(
              processes,
              processRoots.read(),
              processRoots.readGroups(),
              await this.folderOwners(processes, tasks, pass?.folders),
            ),
          };
        },
        options.repeat,
      );
    }
  }

  dispose(): void {
    this.generation++;
    this.processBaseline = undefined;
    this.brake?.dispose();
  }

  /**
   * Simultaneous readers share one bounded window, not independent CPU baselines.
   * `fseventsd: false` neither reads the file change service nor reports its last reading.
   */
  read(receipt?: DiskReceipt, only?: { fseventsd: false }): Promise<ResourceObservation> {
    if (receipt?.epoch === this.epoch) this.disk?.acknowledge(receipt);
    this.daemonWatched = only?.fseventsd !== false;
    if (!this.daemonWatched) this.daemon = undefined;
    if (this.pending) return this.pending;
    const started = (this.options.now ?? (() => performance.now()))();
    const sample = this.sample();
    const generation = this.generation;
    const pending = sample
      .then((observation) => {
        if (generation === this.generation)
          this.options.observed?.(
            observation,
            this.lastProcesses,
            started,
            this.processWindow,
            this.cpuWindow,
            this.processBounds,
          );
        return observation;
      })
      .finally(() => {
        if (this.pending === pending) this.pending = undefined;
      });
    this.pending = pending;
    return pending;
  }

  async readDisk(receipt?: DiskReceipt): Promise<DiskObservation | null> {
    if (receipt?.epoch === this.epoch) this.disk?.acknowledge(receipt);
    if (!this.disk || this.pending || this.diskPending) return null;
    const tasks = this.diskTasks();
    const pending = this.refreshDisk(tasks);
    await pending;
    // If a full resource window started meanwhile, it owns this reading.
    if (this.pending) return null;
    const space = this.diskReading;
    this.diskReading = undefined;
    if (!space) return null;
    const sequence = ++this.sequence;
    const at = (this.options.now ?? (() => performance.now()))();
    const disk = this.disk.observe(space, tasks, at, sequence, async () => {
      const platform = hostPlatform();
      const pass =
        platform === "darwin" || platform === "linux" || tasks.length
          ? await this.options.processes?.()
          : undefined;
      const processes = pass?.rows ?? [];
      const owners = processes.length
        ? this.diskAttribution.owners(
            processes,
            processRoots.read(),
            processRoots.readGroups(),
            await this.folderOwners(processes, tasks, pass?.folders),
          )
        : new Map<number, string>();
      return { processes, owners };
    });
    return { epoch: this.epoch, sequence, disk };
  }

  /**
   * No open task here, or an unreadable listing, attributes nothing by folder.
   * A pass that read the folders itself (`folders`, Linux) needs no second read.
   */
  private async folderOwners(
    rows: ProcessReading[],
    diskTasks: readonly DiskTaskFolders[],
    read?: ReadonlyMap<number, string>,
  ): Promise<Map<number, string>> {
    const tasks = diskTasks.map(({ taskId, work, temp }) => ({
      taskId,
      folders: work ? [work, temp] : [temp],
    }));
    if (tasks.length === 0) return new Map();
    const folders =
      read ?? (await readWorkingFolders(rows.map((row) => row.pid)).catch(() => null));
    return folders ? folderOwners(folders, tasks) : new Map();
  }

  private diskTasks(): readonly DiskTaskFolders[] {
    try {
      return this.options.disk?.tasks() ?? [];
    } catch {
      // A folder inventory unavailable to the watch must not refuse a resource reading.
      return [];
    }
  }

  private diskReading?: VolumeRead;
  private diskPending = false;

  private refreshDisk(tasks: readonly DiskTaskFolders[]): Promise<void> | undefined {
    if (!this.disk || this.diskPending) return;
    this.diskPending = true;
    return this.disk
      .space(tasks)
      .then((reading) => {
        this.diskReading = reading;
      })
      .catch(() => {
        this.diskReading = undefined;
      })
      .finally(() => {
        this.diskPending = false;
      });
  }

  private daemon?: { reading: FseventsdReading; at: number };
  private daemonInFlight = false;
  private daemonWatched = true;

  private readDaemon(): void {
    if (!this.options.fseventsd || !this.daemonWatched || this.daemonInFlight) return;
    this.daemonInFlight = true;
    void this.options
      .fseventsd()
      .then(
        (reading) => {
          this.daemon =
            reading && this.daemonWatched ? { reading, at: performance.now() } : undefined;
        },
        () => {
          this.daemon = undefined;
        },
      )
      .finally(() => {
        this.daemonInFlight = false;
      });
  }

  private acquireProcesses(): Promise<ProcessPass | undefined> | undefined {
    if (!this.options.processes || this.rawPending) return undefined;
    let pending: Promise<ProcessPass | undefined>;
    try {
      pending = this.options.processes().catch(() => undefined);
    } catch {
      return undefined;
    }
    this.rawPending = pending;
    void pending.then(() => {
      if (this.rawPending === pending) this.rawPending = undefined;
    });
    return pending;
  }

  private acquireFolders(
    rows: ProcessReading[],
    tasks: readonly DiskTaskFolders[],
    folders?: ReadonlyMap<number, string>,
  ): Promise<Map<number, string> | undefined> | undefined {
    if (this.foldersPending) return undefined;
    let pending: Promise<Map<number, string> | undefined>;
    try {
      pending = (this.options.folderAttribution ?? this.folderOwners.bind(this))(
        rows,
        tasks,
        folders,
      ).catch(() => undefined);
    } catch {
      return undefined;
    }
    this.foldersPending = pending;
    void pending.then(() => {
      if (this.foldersPending === pending) this.foldersPending = undefined;
    });
    return pending;
  }

  private readMemory(): Promise<{ memory: ResourceMemory | null; started: number; ended: number }> {
    const started = performance.now();
    try {
      return Promise.resolve(this.options.memory?.() ?? null).then(
        (memory) => ({ memory, started, ended: performance.now() }),
        () => ({ memory: null, started, ended: performance.now() }),
      );
    } catch {
      return Promise.resolve({ memory: null, started, ended: performance.now() });
    }
  }

  private readPairedMemory():
    | Promise<{ memory: ResourceMemory | null; started: number; ended: number }>
    | undefined {
    if (this.pairedMemoryPending) return undefined;
    const pending = this.readMemory();
    this.pairedMemoryPending = pending;
    void pending.then(() => {
      if (this.pairedMemoryPending === pending) this.pairedMemoryPending = undefined;
    });
    return pending;
  }

  private async sample(): Promise<ResourceObservation> {
    this.lastProcesses = null;
    this.processWindow = undefined;
    this.cpuWindow = undefined;
    this.processBounds = undefined;
    const stamp = { epoch: this.epoch, sequence: ++this.sequence };
    const unknown = (reason: "unavailable" | "interrupted"): ResourceObservation => ({
      ...stamp,
      status: "unknown",
      reason,
    });
    if (!this.options.memory) return unknown("unavailable");
    try {
      const diskTasks = this.diskTasks();
      void this.refreshDisk(diskTasks);
      this.readDaemon();
      const readCpus = this.options.cpus ?? cpus;
      const now = this.options.now ?? (() => performance.now());
      const readProcess = this.options.processes;
      const generation = ++this.generation;
      const began = performance.now();
      const cutoff = began + ATTRIBUTION_DEADLINE_MS;
      const previous = this.baseline;
      this.baseline = undefined;
      const elapsed = previous ? now() - previous.at : -1;
      const reuse = previous && elapsed >= 0 && elapsed <= RESOURCE_MAX_SAMPLE_MS;
      const initialMemory = this.readMemory();
      const pendingPass = this.acquireProcesses();
      const first = reuse ? previous.cpus : readCpus();
      const start = reuse ? previous.at : now();
      const pause = this.options.wait ?? wait;
      // Timers can wake just before their requested millisecond, more than once.
      // Wait until the window is finished rather than presenting an early wake
      // as missing CPU information. A reused window may be finished already.
      const remaining = () => RESOURCE_SAMPLE_MS - (now() - start);
      while (remaining() > 0) await pause(Math.ceil(remaining()));
      const last = readCpus();
      const at = now();
      const sampleMs = at - start;
      if (sampleMs < RESOURCE_SAMPLE_MS || sampleMs > RESOURCE_MAX_SAMPLE_MS)
        return unknown("interrupted");
      if (first.length === 0 || first.length !== last.length || last.length > 65_536)
        return unknown("interrupted");
      const validPass = (pass: ProcessPass | undefined): pass is ProcessPass =>
        !!pass?.rows?.length &&
        Number.isFinite(pass.began) &&
        Number.isFinite(pass.ended) &&
        pass.began >= began &&
        pass.began <= pass.ended &&
        pass.ended <= performance.now() &&
        performance.now() <= cutoff;
      const acquired = pendingPass ? await beforeCutoff(pendingPass, cutoff) : undefined;
      const processAge = this.processBaseline ? began - this.processBaseline.ended : -1;
      let firstPass =
        processAge >= 0 && processAge <= RESOURCE_MAX_SAMPLE_MS ? this.processBaseline : undefined;
      let lastPass = validPass(acquired) ? acquired : undefined;
      let pairedPending =
        lastPass && performance.now() < cutoff ? this.readPairedMemory() : undefined;
      let paired = pairedPending ? await beforeCutoff(pairedPending, cutoff) : undefined;
      if (!firstPass && lastPass) {
        firstPass = lastPass;
        const next = this.acquireProcesses();
        const nextPass = next ? await beforeCutoff(next, cutoff) : undefined;
        if (validPass(nextPass)) {
          lastPass = nextPass;
          pairedPending = this.readPairedMemory();
          paired = pairedPending ? await beforeCutoff(pairedPending, cutoff) : undefined;
        }
      }
      const folderPending =
        lastPass?.rows && performance.now() < cutoff
          ? this.acquireFolders(lastPass.rows, diskTasks, lastPass.folders)
          : undefined;
      const folders = folderPending ? await beforeCutoff(folderPending, cutoff) : undefined;
      const initial = await initialMemory;
      if (generation !== this.generation) return unknown("interrupted");
      if (paired && (!paired.memory || !validResourceMemory(paired.memory)))
        return unknown("unavailable");
      const validPair =
        !!lastPass &&
        !!paired?.memory &&
        validResourceMemory(paired.memory) &&
        lastPass.ended <= paired.started &&
        paired.ended - lastPass.ended <= ATTRIBUTION_BUDGET_MS;
      const memory = validPair && paired ? paired.memory : initial.memory;
      if (!memory || !validResourceMemory(memory)) return unknown("unavailable");
      if (!validPair) lastPass = undefined;
      const lastProcesses = lastPass?.rows ?? null;
      this.lastProcesses = lastProcesses;
      this.baseline = { cpus: last, at };
      if (lastPass && paired) {
        this.processBaseline = lastPass;
        this.processBounds = {
          began: lastPass.began,
          ended: lastPass.ended,
          memoryStarted: paired.started,
          memoryEnded: paired.ended,
        };
      }
      const firstProcesses = firstPass?.rows ?? null;
      const firstAt = firstPass?.beganWall ?? 0;
      const processMs = firstPass && lastPass ? lastPass.ended - firstPass.ended : 0;
      if (firstPass && lastPass && firstPass !== lastPass)
        this.processWindow = processWindow(firstPass, lastPass);
      if (lastPass && firstProcesses && firstPass !== lastPass)
        this.attribution.owners(firstProcesses, processRoots.read(), processRoots.readGroups());
      const diskAndProcessOwners = lastProcesses
        ? this.attribution.owners(
            lastProcesses,
            processRoots.read(),
            processRoots.readGroups(),
            folders,
          )
        : new Map<number, string>();
      const processes = lastProcesses
        ? processResources(
            firstPass !== lastPass ? (firstProcesses ?? []) : [],
            lastProcesses,
            diskAndProcessOwners,
            processMs,
            firstPass !== lastPass ? firstAt : undefined,
          )
        : { status: "unknown" as const };
      const space = this.diskReading;
      this.diskReading = undefined;
      const disk =
        space &&
        this.disk?.observe(
          space,
          diskTasks,
          now(),
          stamp.sequence,
          lastProcesses
            ? { processes: lastProcesses, owners: diskAndProcessOwners }
            : async () => {
                const pass = await this.options.processes?.();
                const rows = pass?.rows ?? [];
                const owners = rows.length
                  ? this.diskAttribution.owners(
                      rows,
                      processRoots.read(),
                      processRoots.readGroups(),
                      await this.folderOwners(rows, diskTasks, pass?.folders),
                    )
                  : new Map<number, string>();
                return { processes: rows, owners };
              },
        );
      let total = 0;
      let idle = 0;
      for (let index = 0; index < last.length; index++) {
        const before = first[index]?.times;
        const after = last[index]?.times;
        if (!before || !after) return unknown("interrupted");
        let cpuTotal = 0;
        for (const field of ["user", "nice", "sys", "idle", "irq"] as const) {
          const delta = after[field] - before[field];
          if (!Number.isFinite(delta) || delta < 0) return unknown("interrupted");
          cpuTotal += delta;
        }
        if (cpuTotal <= 0) return unknown("interrupted");
        total += cpuTotal;
        idle += after.idle - before.idle;
      }
      const fseventsd =
        this.daemonWatched && this.daemon && performance.now() - this.daemon.at < 90_000
          ? this.daemon.reading
          : undefined;
      this.cpuWindow = { epoch: this.epoch, start, end: at };
      return {
        ...stamp,
        status: "sampled",
        sampleMs,
        cpu: { logicalCpus: last.length, idleFraction: idle / total },
        memory,
        ...(disk ? { disk } : {}),
        ...(readProcess ? { processes } : {}),
        ...(fseventsd ? { fseventsd } : {}),
      };
    } catch {
      return unknown("unavailable");
    }
  }
}
