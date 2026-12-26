import type { GitProcessOptions } from "./gitProcess";

/** What the app's process tells the process that runs its gits (`gitRunner.ts`, `gitRunProcess.ts`). */
export type GitRunParent =
  | {
      type: "run";
      id: number;
      file: string;
      args: readonly string[];
      options: Omit<GitProcessOptions, "signal" | "onStart">;
      /** Whether a `stop` may follow, which gives the git a process group of its own (`gitProcess.ts`). */
      stoppable: boolean;
    }
  | { type: "stop"; id: number };

/** What that process answers: `ready` once, then one end for each run. */
export type GitRunChild =
  | { type: "ready" }
  | { type: "done"; id: number; stdout: string }
  | { type: "failed"; id: number; failure: GitRunFailure };

/** An error as a message carries it: neither a structured clone nor JSON keeps an error's own fields. */
export type GitRunFailure = {
  kind: "Error" | "RangeError" | "TypeError";
  message: string;
  fields: Record<string, unknown>;
};

export function failureOf(caught: unknown): GitRunFailure {
  const error = caught instanceof Error ? caught : new Error(String(caught));
  // i18n-exempt: the name of an error class, never shown
  let kind: GitRunFailure["kind"] = "Error";
  if (error instanceof RangeError) kind = "RangeError";
  else if (error instanceof TypeError) kind = "TypeError";
  return { kind, message: error.message, fields: { ...error } };
}

const KINDS = { Error, RangeError, TypeError };

/** The error `failure` was read from; `stoppedBy` gives a stopped run the reason its signal holds here. */
export function errorOf(failure: GitRunFailure, stoppedBy?: AbortSignal): Error {
  const stopped = stoppedBy !== undefined && failure.fields.code === "ABORT_ERR";
  const error = new KINDS[failure.kind](
    failure.message,
    stopped ? { cause: stoppedBy.reason } : undefined,
  );
  return Object.assign(error, failure.fields);
}
