import type { BashOutcome } from "../jobs/jobManager";
import type { TaskShell } from "../session/session";

/** The crewmate tool whose call registers an outside wait (`wait_for`). */
export const WAIT_FOR_TOOL_NAME = "wait_for";

/** The wait tool's timeout range, in seconds (an hour is well inside a background job's bound). */
export const WAIT_FOR_MAX_TIMEOUT_SECONDS = 3600;

/**
 * One condition a crewmate asks the app to wait for. Exactly one kind is
 * set; the watcher holds when a URL answers, a path exists or a command exits.
 */
export type WaitForRequest =
  | { kind: "url"; url: string; timeoutSeconds: number }
  | { kind: "file"; path: string; timeoutSeconds: number }
  | { kind: "command"; command: string; timeoutSeconds: number };

/**
 * Runs the watcher as an ordinary background job of the owner where its
 * shell lives, so its exit wakes that owner by the existing job-exit path.
 */
export type WaitForRunner = (input: {
  ownerId: string;
  command: string;
  cwd: string;
  background: true;
  shell?: TaskShell;
  selfWaking?: true;
}) => Promise<BashOutcome>;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function validatedUrl(url: string): string {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // i18n-exempt: refusal served only to the crewmate
    throw new Error("url must be a full http or https address.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    // i18n-exempt: refusal served only to the crewmate
    throw new Error("url must be a full http or https address.");
  return trimmed;
}

function watcherCommand(request: WaitForRequest): string {
  const timeout = request.timeoutSeconds;
  if (request.kind === "url") {
    const url = shellQuote(validatedUrl(request.url));
    const maxTime = Math.min(10, timeout);
    // i18n-exempt: watcher shell script served only to the crewmate
    return [
      "if ! command -v curl >/dev/null 2>&1; then printf '%s\\n' 'wait_for did not start: curl is not available to check a URL'; exit 127; fi",
      `deadline=$((SECONDS + ${timeout}))`,
      `while ! curl -fs --max-time ${maxTime} -o /dev/null ${url}; do`,
      `if [ "$SECONDS" -ge "$deadline" ]; then printf 'wait_for timed out after ${timeout}s: URL did not answer: %s\\n' ${url}; exit 124; fi`,
      "sleep 1",
      "done",
      `printf 'wait_for held: URL answered: %s\\n' ${url}`,
    ].join("\n");
  }
  if (request.kind === "file") {
    const path = request.path.trim();
    if (!path)
      // i18n-exempt: refusal served only to the crewmate
      throw new Error("file must name a path to wait for.");
    const target = shellQuote(path);
    // i18n-exempt: watcher shell script served only to the crewmate
    return [
      `deadline=$((SECONDS + ${timeout}))`,
      `while [ ! -e ${target} ]; do`,
      `if [ "$SECONDS" -ge "$deadline" ]; then printf 'wait_for timed out after ${timeout}s: file did not appear: %s\\n' ${target}; exit 124; fi`,
      "sleep 1",
      "done",
      `printf 'wait_for held: file exists: %s\\n' ${target}`,
    ].join("\n");
  }
  const command = request.command;
  if (!command.trim())
    // i18n-exempt: refusal served only to the crewmate
    throw new Error("command must name a command to wait for.");
  const program = shellQuote(command);
  // i18n-exempt: watcher shell script served only to the crewmate
  return [
    "set -m 2>/dev/null || true",
    `deadline=$((SECONDS + ${timeout}))`,
    `bash -c ${program} &`,
    "wait_pid=$!",
    // The job's own stop sends TERM to this shell's group; end the watched command too.
    `trap 'kill -TERM -- "-$wait_pid" 2>/dev/null || kill -TERM "$wait_pid" 2>/dev/null || true; exit 143' TERM`,
    'while kill -0 "$wait_pid" 2>/dev/null; do',
    `if [ "$SECONDS" -ge "$deadline" ]; then kill -TERM -- "-$wait_pid" 2>/dev/null || kill -TERM "$wait_pid" 2>/dev/null || true; sleep 1; kill -KILL -- "-$wait_pid" 2>/dev/null || kill -KILL "$wait_pid" 2>/dev/null || true; wait "$wait_pid" 2>/dev/null || true; printf 'wait_for timed out after ${timeout}s: command still running, stopped\\n'; exit 124; fi`,
    "sleep 1",
    "done",
    'wait "$wait_pid"',
    "wait_code=$?",
    `printf 'wait_for held: command exited %s\\n' "$wait_code"`,
    'exit "$wait_code"',
  ].join("\n");
}

function waitLabel(request: WaitForRequest): string {
  // i18n-exempt: wake text served only to the crewmate
  if (request.kind === "url") return `URL ${request.url.trim()} to answer`;
  // i18n-exempt: wake text served only to the crewmate
  if (request.kind === "file") return `file ${request.path.trim()} to appear`;
  // i18n-exempt: wake text served only to the crewmate
  return "a command to exit";
}

/**
 * Register one wait for a playing task: starts its watcher as a background
 * job and returns the tool receipt immediately. The app wakes the task when
 * the job exits, whether the condition held or the timeout stopped it.
 */
export async function startWaitFor(
  run: WaitForRunner,
  input: { ownerId: string; cwd: string; shell?: TaskShell } & WaitForRequest,
): Promise<string> {
  const timeout = input.timeoutSeconds;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > WAIT_FOR_MAX_TIMEOUT_SECONDS)
    // i18n-exempt: refusal served only to the crewmate
    throw new Error(
      `timeout_seconds must be a whole number from 1 to ${WAIT_FOR_MAX_TIMEOUT_SECONDS}.`,
    );
  const command = watcherCommand(input);
  const outcome = await run({
    ownerId: input.ownerId,
    command,
    cwd: input.cwd,
    background: true,
    selfWaking: true,
    ...(input.shell ? { shell: input.shell } : {}),
  });
  // i18n-exempt: wake receipt served only to the crewmate
  if (outcome.kind === "job")
    return `Waiting in background job ${outcome.jobId} for ${waitLabel(input)}. End your turn; the app wakes you when the condition holds or after ${timeout} seconds.`;
  const said = outcome.output.trim();
  // The watcher never became a job, so no exit will wake the crewmate: say so instead of letting it wait.
  // i18n-exempt: wake receipt served only to the crewmate
  return `The wait did not start as a background job (exit ${outcome.exitCode ?? "none"})${said ? `: ${said}` : "."}`;
}
