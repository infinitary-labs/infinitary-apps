/**
 * Physical-system observations, not task limits or available scheduling capacity.
 * A panel sees installed memory, the one memory-used figure, Mac pressure, known disks and graphics use.
 * It does not see the raw counts, so it cannot compute its own RAM used.
 * Unknown never means zero usage. A missing figure is unknown, never zero.
 * Ages come from the home's receiver, not a computer's wall clock.
 * Live readings stay in memory and are not history.
 */
export type PanelComputerResourceReading =
  | {
      status: "fresh";
      ageMs: number;
      /** Bytes of installed memory counted as used. Absent means unknown, never zero. */
      memoryUsedBytes?: number;
      /** The localized startup disk name and working-copy disk names with their byte counts. A missing list or disk means unknown, never zero. */
      disks?: { name: string; freeBytes: number; totalBytes: number }[];
      observation: {
        status: "sampled";
        epoch: string;
        sequence: number;
        sampleMs: number;
        cpu: { logicalCpus: number; idleFraction: number };
        memory: {
          totalBytes: number;
          /** Absent when this reading did not carry a Mac pressure level. */
          memoryPressure?: "normal" | "warning" | "critical";
        };
        /**
         * The share of the graphics chip in use, 0 to 1, which a Mac with an
         * Apple chip reads. Absent means unknown, never zero.
         */
        graphics?: { busyFraction: number };
      };
    }
  | {
      status: "unknown";
      reason:
        | "missing"
        | "stale"
        | "out-of-reach"
        | "unsupported"
        | "unavailable"
        | "invalid"
        | "timeout";
    };

/** computers.resources: the home (null) and each paired work computer. */
export type PanelComputerResources = {
  computers: {
    computerId: string | null;
    label: string;
    reading: PanelComputerResourceReading;
  }[];
};

/** One declared heavy run in a computer's line. Demand is what the caller asked to hold, never measured use. */
export type PanelHeavyRun = {
  id: string;
  /** The task's id as `tasks.board` names it; its key and title are read there. */
  taskId: string;
  state: "waiting" | "running";
  demand: { cpu: number; memoryBytes: number };
  /**
   * The waiting runs that start before this one; 0 for a running run.
   * It can go up when a more urgent run joins.
   */
  ahead: number;
  /** Why it waits, when the line said. */
  reason?: "line" | "capacity" | "pressure" | "unavailable";
  /** First in line and waiting for room: what the line had to give when it last compared. */
  free?: { cpu: number; memoryBytes: number };
  /** Held because the disk of its task's work is under the disk floor: that disk's free bytes. */
  diskFreeBytes?: number;
  /** Since it joined the line, and since it started; absent is unknown, never zero. */
  ageMs?: number;
  runningMs?: number;
  /** It holds room for its task's container while that is open, with or without a command running. */
  container?: true;
};

export type PanelHeavyRunLine =
  | {
      status: "fresh";
      /** The computer's System resource scheduler is off, so its line starts every run at once. */
      scheduler?: "off";
      /** The line refuses every run because it could not save them, and since when on that computer's clock. */
      stopped?: { cause: "disk-full" | "not-writable" | "unreadable" | "other"; since: number };
      runs: PanelHeavyRun[];
    }
  | {
      /** Its line cannot be read now. */
      status: "unknown";
      /** The computer's System resource scheduler is off, so its line starts every run at once. */
      scheduler?: "off";
      /** The line refuses every run because it could not save them, and since when on that computer's clock. */
      stopped?: { cause: "disk-full" | "not-writable" | "unreadable" | "other"; since: number };
      /**
       * The last known runs: they may have ended and their ages are as of that
       * reading, so show them as old, never as current. Absent when there is no
       * line reading, and neither that nor an empty list means there are none.
       */
      runs?: PanelHeavyRun[];
    };

/** computers.runs: the heavy-run line of the home (null) and of each paired work computer. */
export type PanelComputerRuns = {
  computers: {
    computerId: string | null;
    label: string;
    line: PanelHeavyRunLine;
  }[];
};
