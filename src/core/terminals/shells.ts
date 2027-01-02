import type { HeldPersonTerminal } from "@shared/personTerminals";
import type { TerminalStepResult } from "@shared/terminalStep";
import type { TerminalChunk, TerminalRead, TerminalSize, TerminalStart } from "@shared/terminals";
import type { PtyProgram } from "./pty";

type Now<T> = T | Promise<T>;

/** One of the person's terminals from before this service started, with how it ended if it has. */
export type AdoptedTerminal = { terminal: HeldPersonTerminal; end?: TerminalStepResult };

/**
 * This computer's shells as its service uses them (docs/terminals.md, "Where
 * a terminal lives"): held by a program of their own that outlives the
 * service (`HeldShells`), or in this one's memory (`Terminals`).
 */
export type Shells = {
  /** Starts `run` with `begin`, once however often it is asked. */
  start: (run: string, begin: () => Promise<TerminalStart>) => Promise<TerminalStart>;
  /** Runs `program` as `run`'s shell; `person` marks one the person opened for themselves. */
  openProgram: (
    run: string,
    size: TerminalSize,
    program: PtyProgram,
    person?: HeldPersonTerminal,
  ) => Promise<void>;
  read: (ask: TerminalRead) => Promise<TerminalChunk>;
  type: (run: string, data: string) => Now<{ ok: boolean }>;
  resize: (run: string, size: TerminalSize) => Now<{ ok: boolean }>;
  kill: (run: string, signal?: string) => void;
  ended: (run: string) => Promise<TerminalStepResult>;
  /** The command in front of the person's shell, empty at its prompt, or null where nothing tells. */
  inFront: (run: string) => Promise<string | null>;
  /** The person's terminals held since before this service started; absent where none can be. */
  adopted?: () => Promise<AdoptedTerminal[]>;
  /** Nothing more opens here for now: what holds the shells goes with the last of them. */
  rest?: () => void;
  /** The service is going, and the shells with it where `ends` says so or nothing else holds them. */
  dispose: (how?: { ends: boolean }) => Promise<void> | void;
};
