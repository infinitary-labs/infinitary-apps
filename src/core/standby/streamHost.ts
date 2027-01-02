import type { StandbyHome, StandbyView } from "@shared/standby";
import type { StepRunner } from "../freeze/passSteps";
import type { LogFolding } from "../storage/sqliteThread";
import type { PagesDatabase } from "./logs";

/** What the home's side of keeping copies needs from the core. */
export type StandbyStreamHost = {
  userData: string;
  claudeDir: string | null;
  /** This computer's own folder for the stream's kept changes, outside the record. */
  stagingDir: string;
  /** The databases whose changes cross as pages; any other database crosses whole when it changes. */
  pagesDatabases: () => PagesDatabase[];
  ask: (deviceId: string, channel: string, args: unknown) => Promise<unknown>;
  inReach: (deviceId: string) => boolean;
  /** The computer is connected and its version lists `standby-copy`. */
  speaksCopy: (deviceId: string) => boolean;
  /** Its version lists `standby-copy-packs`, so a full copy's files cross in packs; none from before. */
  speaksPacks?: (deviceId: string) => boolean;
  /**
   * Its version lists `standby-kept-jobs`, so its copy takes the record of
   * kept jobs, which one from before would take for its own on a takeover.
   */
  speaksKeptJobs?: (deviceId: string) => boolean;
  /** Hears each computer come into reach and go; answers its own unsubscribe. */
  onReach: (listener: (deviceId: string) => void) => () => void;
  /**
   * The computer's version lists `standby-take-over`, so it is told what
   * taking over needs beside the record; none from before.
   */
  speaksTakeOver?: (deviceId: string) => boolean;
  /**
   * What taking over needs that the record does not hold (docs/devices.md,
   * "Taking over"), less what the stream itself says; null while it cannot
   * be read.
   */
  homeFacts?: () => Promise<Omit<StandbyHome, "stream" | "seq" | "at" | "copies"> | null>;
  /** A computer's name as the list says it. */
  nameOf?: (deviceId: string) => string;
  emit: (views: StandbyView[]) => void;
  /**
   * Where the named computers would answer changed (`addresses`): a copy
   * named or dropped, or a hello that said new addresses, so the home tells
   * every device again.
   */
  addressesChanged?: () => void;
  log: (line: string) => void;
  now?: () => number;
  /** Times the rescan and what the main thread does with each part of a look's findings, for the freeze recorder (`PassSteps.run`). */
  step?: StepRunner;
  /** How long each turn of a walk over the record works: `WALK_SLICE_MS` unless a test stands in a shorter one. */
  walkSliceMs?: number;
  /** Folds each log back: the process's database thread unless a test stands in. */
  thread?: LogFolding;
  /** Whether the record's recursive watches run on a thread of their own (`WatchThread`): on Linux unless a test says otherwise. */
  watchApart?: boolean;
};
