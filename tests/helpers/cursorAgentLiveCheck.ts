import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { expect } from "vitest";
import type { GrokProgram } from "../../src/core/cursorAgent/cursorAgentAuth";
import { CursorAgentAuthBackend } from "../../src/core/cursorAgent/cursorAgentAuth";
import {
  cursorAgentConfigFile,
  cursorAgentTokenFile,
} from "../../src/core/cursorAgent/cursorAgentFolder";
import { createCursorAgentSessionFactory } from "../../src/core/cursorAgent/session";
import { hostEnv } from "../../src/core/hostEnv";
import { AccountVault } from "../../src/core/pi/accountVault";
import { CREWMATE_TOOLS } from "../../src/core/pi/crewmateTaskTools";
import type { ModelSession, SessionEvent, SessionResume } from "../../src/core/session/session";
import { bindTools } from "../../src/core/session/tools";
import { readSession } from "../../src/core/storage/sessionReader";
import { codingSpec } from "./codingSession";
import { crewmateToolDelegate } from "./crewmateToolDelegate";
import { ownerAlive } from "./runTempRoot";
import { scratchDir } from "./scratchDirs";

/**
 * What the Cursor backend's live check (`src/core/cursorAgent/
 * cursorAgentTools.live.test.ts`) runs on and reads: the account it may use,
 * the log the pass-through (`tests/helpers/acpTap.ts`) keeps of what Grok
 * Build itself sent and answered, and the evidence it keeps.
 */

/**
 * The Cursor account in a scratch store the live check may run on: the
 * store the isolated launcher ran the app on (`launchApp`'s `userDataDir`),
 * where the app's own sign-in finished, read through that store's vault as
 * the app reads it. Refused before the session writes anything there or
 * the program starts unless the store lies outside the person's home folder, where the app's
 * own store and the program's own folder live, its vault holds exactly one
 * Cursor account, and every folder and file from the store to the
 * program's config and sign-in is the store's own: no link, and a file
 * with no other name. The session writes that config and the program reads
 * that sign-in, so neither can reach the person's own.
 */
export function liveCursorAccount(store: string): { accountId: string; home: string } {
  const root = realpathSync(resolve(store));
  for (const personal of new Set([homedir(), userInfo().homedir])) {
    const where = relative(realpathSync(personal), root);
    if (where === "" || (!where.startsWith("..") && !isAbsolute(where))) {
      throw new Error(`${root} lies in the person's home folder, not a scratch store`);
    }
  }
  const accountsDir = join(root, "accounts");
  own(accountsDir, "folder");
  own(join(accountsDir, "registry.json"), "file");
  const vault = AccountVault.create({ accountsDir }, { backends: [new CursorAgentAuthBackend()] });
  const accounts = vault.list(CURSOR_AGENT_PROVIDER_ID);
  const [account] = accounts;
  if (!account || accounts.length > 1) {
    throw new Error(`${root} holds ${accounts.length} Cursor accounts, not one`);
  }
  const binding = vault.binding(account.id);
  if (binding.via !== "cursor-agent-folder") {
    throw new Error(`${account.id} is not a Cursor account's folder`);
  }
  const { home } = binding;
  own(home, "folder");
  own(dirname(cursorAgentConfigFile(home)), "folder");
  const config = cursorAgentConfigFile(home);
  // The session writes the config at its start; one already there, a link
  // to nothing included, must be the store's own file.
  if (lstatSync(config, { throwIfNoEntry: false })) own(config, "file");
  own(cursorAgentTokenFile(home), "file");
  return { accountId: account.id, home };
}

/** Refuses a path that is not the store's own folder or file. */
function own(path: string, kind: "folder" | "file"): void {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new Error(`${path} is missing, or a link to nothing`);
  }
  if (real !== path) throw new Error(`${path} is reached through a link`);
  const stat = statSync(path);
  if (kind === "folder" && !stat.isDirectory()) throw new Error(`${path} is not a folder`);
  if (kind === "file" && (!stat.isFile() || stat.nlink !== 1)) {
    throw new Error(`${path} is not a file of the store's own`);
  }
}

/** A protocol message as the pass-through logged it. */
type Rpc = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
};

/** One line of the pass-through's log: every line names the program's process. */
export type Tapped = {
  pid: number;
  args?: string[];
  watcher?: number;
  to?: Rpc;
  from?: Rpc;
  orphaned?: true;
  killed?: true;
};

export function readTap(path: string): Tapped[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Tapped);
}

/**
 * Each prompt the client sent, with the program's own answer to it: the
 * answer with the prompt's id from the same run of the program, since each
 * run numbers its requests from the start.
 */
export function promptsOf(tapped: readonly Tapped[]) {
  return tapped.flatMap((line) => {
    const sent = line.to;
    if (sent?.method !== "session/prompt") return [];
    const answer = tapped.find(
      (other) => other.pid === line.pid && other.from?.id === sent.id && !other.from?.method,
    )?.from;
    return [
      {
        pid: line.pid,
        blocks: (sent.params?.prompt ?? []) as { type: string; text?: string }[],
        answer: answer?.result as { stopReason?: string; _meta?: { modelId?: string } } | undefined,
      },
    ];
  });
}

/** Every process the pass-through started or watched with: each program and its watcher. */
export function processesOf(tapped: readonly Tapped[]): number[] {
  return [
    ...new Set(
      tapped.flatMap((line) => [
        ...(line.args ? [line.pid] : []),
        ...(typeof line.watcher === "number" ? [line.watcher] : []),
      ]),
    ),
  ];
}

/**
 * The program's own runs of a shell command, found by the command it was
 * given (`rawInput.command`, where the protocol puts it), never by words
 * anywhere else in an update; each with whether the program said it
 * completed and the result the app's record kept for that call.
 */
export function commandRuns(
  tapped: readonly Tapped[],
  entries: readonly { message?: unknown }[],
  command: string,
) {
  const updates = tapped.flatMap((line) =>
    line.from?.method === "session/update"
      ? [
          (line.from.params?.update ?? {}) as {
            toolCallId?: string;
            status?: string;
            rawInput?: { command?: unknown };
          },
        ]
      : [],
  );
  const ids = new Set(
    updates.flatMap((update) =>
      update.toolCallId &&
      typeof update.rawInput?.command === "string" &&
      update.rawInput.command.trim() === command
        ? [update.toolCallId]
        : [],
    ),
  );
  return [...ids].map((callId) => {
    const result = entries.find((entry) => {
      const message = entry.message as { role?: string; toolCallId?: string } | undefined;
      return message?.role === "toolResult" && message.toolCallId === callId;
    })?.message as { isError?: boolean; content?: { text?: string }[] } | undefined;
    return {
      callId,
      completed: updates.some(
        (update) => update.toolCallId === callId && update.status === "completed",
      ),
      result: result && {
        isError: result.isError === true,
        lines: (result.content ?? [])
          .flatMap((part) => (part.text ?? "").split(/\r?\n/))
          .map((line) => line.trim()),
      },
    };
  });
}

/**
 * Waits up to `waitMs` for every process to end, then kills any still
 * running and answers which they were.
 */
export async function retire(pids: readonly number[], waitMs: number): Promise<number[]> {
  const until = Date.now() + waitMs;
  while (pids.some(ownerAlive) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 100));
  }
  const left = pids.filter(ownerAlive);
  for (const pid of left) process.kill(pid, "SIGKILL");
  return left;
}

/**
 * Keeps a check's evidence in `folder` as `<name>.<part>.json[l]`: the
 * pass-through's log, the calls the app's tools answered, and the record's
 * entries, each with the person's home folder's path replaced by `~`.
 */
export function keepEvidence(
  folder: string,
  name: string,
  parts: { tapLog: string; calls: unknown; record: unknown; left: number[] },
  home: string,
): void {
  mkdirSync(folder, { recursive: true });
  const hidden = (text: string) =>
    text.split(JSON.stringify(home).slice(1, -1)).join("~").split(home).join("~");
  const tap = statSync(parts.tapLog, { throwIfNoEntry: false })
    ? readFileSync(parts.tapLog, "utf8")
    : "";
  writeFileSync(join(folder, `${name}.acp.jsonl`), hidden(tap));
  for (const [part, value] of [
    ["calls", parts.calls],
    ["record", parts.record],
    ["left", parts.left],
  ] as const) {
    writeFileSync(join(folder, `${name}.${part}.json`), hidden(JSON.stringify(value, null, 2)));
  }
}

const TAP = join(import.meta.dirname, "acpTap.ts");

/** How long a check waits for the program and its watcher to end once its sessions closed. */
const RETIRE_MS = 10_000;

/**
 * A crewmate on a Cursor account, run through the pass-through: its
 * session factory and spec on the account's home, in a scratch working
 * copy, with the app's real crewmate tool list answering through a stand-in
 * (`calls`), so nothing reaches the person's cards, tasks or project host.
 * `end` closes every session it opened, waits for every process the
 * pass-through started to end, kills any left, and keeps the evidence when
 * given a folder; `within` runs a check's body and then `end`, so a check
 * that failed, an opening refused included, still leaves its trace and its
 * programs gone.
 */
export function liveCrewmate(input: {
  accountId: string;
  home: string;
  program: GrokProgram;
  model: string;
  instructions: string;
  isolationWaitMs?: number;
}) {
  const root = scratchDir("infinitary-cursor-agent-live-");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const tapLog = join(root, "acp.jsonl");
  const delegate = crewmateToolDelegate();
  const factory = createCursorAgentSessionFactory({
    clientVersion: "0.0.0-live",
    accountHome: (accountId) => (accountId === input.accountId ? input.home : undefined),
    program: (env) => {
      const program = input.program(env);
      return (
        program && {
          command: process.execPath,
          args: [TAP, tapLog, program.command, ...program.args],
        }
      );
    },
    ...(input.isolationWaitMs !== undefined ? { isolationWaitMs: input.isolationWaitMs } : {}),
  });
  const spec = codingSpec({
    binding: { backend: "cursor-agent", accountId: input.accountId },
    cwd,
    instructions: input.instructions,
    tools: bindTools(CREWMATE_TOOLS, delegate),
    recordDir: join(root, "record"),
    model: { provider: CURSOR_AGENT_PROVIDER_ID, id: input.model },
  });
  const sessions: ModelSession[] = [];
  const open = async (resume?: SessionResume) => {
    const session = await factory.open(
      resume && spec.shape.turns === "rolling"
        ? { ...spec, shape: { ...spec.shape, record: { ...spec.shape.record, resume } } }
        : spec,
    );
    sessions.push(session);
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    return { session, events };
  };
  const tapped = (): Tapped[] =>
    statSync(tapLog, { throwIfNoEntry: false }) ? readTap(tapLog) : [];
  const end = async (evidence?: { folder: string; name: string }): Promise<number[]> => {
    for (const session of sessions) {
      session.dispose();
      await session.closed();
    }
    const left = await retire(processesOf(tapped()), RETIRE_MS);
    if (evidence) {
      // A reopened conversation writes on in the record its first session began.
      const paths = new Set(sessions.flatMap((session) => session.recordPath() ?? []));
      const record = [...paths].flatMap((path) =>
        readSession(path).entries.filter((entry) => entry.type === "message"),
      );
      keepEvidence(
        evidence.folder,
        evidence.name,
        { tapLog, calls: delegate.calls, record, left },
        hostEnv().HOME ?? homedir(),
      );
    }
    return left;
  };
  /**
   * Runs a check's body, then `end`, whether the body passed or failed: a
   * failed body keeps its own error, and a program left running fails the
   * check beside it.
   */
  const within = async <T>(
    evidence: { folder: string; name: string } | undefined,
    body: () => Promise<T>,
  ): Promise<T> => {
    let result: T;
    try {
      result = await body();
    } finally {
      expect.soft(await end(evidence), "programs left running").toEqual([]);
    }
    return result;
  };
  return { cwd, open, delegate, tapped, end, within };
}
