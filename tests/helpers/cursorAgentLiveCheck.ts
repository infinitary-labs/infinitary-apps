import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import type { AcpSeen } from "../../src/core/acp/acpConnection";
import type { GrokProgram } from "../../src/core/cursorAgent/cursorAgentAuth";
import {
  cursorAgentAccountHome,
  cursorAgentConfigFile,
  cursorAgentTokenFile,
} from "../../src/core/cursorAgent/cursorAgentFolder";
import { createCursorAgentSessionFactory } from "../../src/core/cursorAgent/session";
import { hostEnv } from "../../src/core/hostEnv";
import { CREWMATE_TOOLS } from "../../src/core/pi/crewmateTaskTools";
import { endHolder, findFolderHolders } from "../../src/core/placed/folderHolders";
import type { ModelSession, SessionEvent, SessionResume } from "../../src/core/session/session";
import { bindTools } from "../../src/core/session/tools";
import { readSession } from "../../src/core/storage/sessionReader";
import { codingSpec } from "./codingSession";
import { crewmateToolDelegate } from "./crewmateToolDelegate";
import { STORE_REFERENCE_FILE } from "./launchedStore";
import { scratchDir } from "./scratchDirs";

/**
 * What the Cursor backend's live check (`src/core/cursorAgent/
 * cursorAgentTools.live.test.ts`) runs on and reads: the account it may use,
 * what Grok Build itself was sent and answered, as the session observes it,
 * and the evidence it keeps.
 */

/**
 * The Cursor account in a scratch store the live check may run on: a store
 * the isolated launcher ran the app on and left its reference in
 * (`tests/helpers/launchedStore.ts`), where the app's own sign-in finished.
 * Refused before the session writes anything there or the program starts
 * unless the store lies outside the person's home folder, where the app's
 * own store and the program's own folder live; its reference names the
 * store's own place; its registry holds exactly one Cursor account, whose
 * folder lies inside the store; and every folder and file from the store
 * to the program's config and sign-in is the store's own: no link, and a
 * file with no other name. The session writes that config and the program
 * reads that sign-in, so neither can reach the person's own.
 *
 * The registry is read, never opened as the app's vault: opening it
 * rewrites a registry an older build saved.
 */
export function liveCursorAccount(store: string): { accountId: string; home: string } {
  const root = realpathSync(resolve(store));
  for (const personal of new Set([homedir(), userInfo().homedir])) {
    if (inside(realpathSync(personal), root)) {
      throw new Error(`${root} lies in the person's home folder, not a scratch store`);
    }
  }
  const referenceFile = join(root, STORE_REFERENCE_FILE);
  if (!lstatSync(referenceFile, { throwIfNoEntry: false })) {
    throw new Error(`${root} holds no reference from the isolated launcher`);
  }
  own(referenceFile, "file");
  if (readJson(referenceFile).store !== root) {
    throw new Error(`${root} is not the store the isolated launcher's reference names`);
  }
  const accountsDir = join(root, "accounts");
  own(accountsDir, "folder");
  const registryFile = join(accountsDir, "registry.json");
  own(registryFile, "file");
  const { accounts } = readJson(registryFile);
  const cursor = (Array.isArray(accounts) ? accounts : []).filter(
    (account: { providerId?: unknown }) => account?.providerId === CURSOR_AGENT_PROVIDER_ID,
  );
  const [account] = cursor;
  if (!account || cursor.length > 1) {
    throw new Error(`${root} holds ${cursor.length} Cursor accounts, not one`);
  }
  const accountId = String(account.id);
  // The vault keeps an account's folder at `accounts/<provider>/<id>`.
  const home = cursorAgentAccountHome(join(accountsDir, CURSOR_AGENT_PROVIDER_ID, accountId));
  if (!inside(root, home)) throw new Error(`${accountId} names a folder outside ${root}`);
  own(home, "folder");
  const config = cursorAgentConfigFile(home);
  own(dirname(config), "folder");
  // The session writes the config at its start; one already there, a link
  // to nothing included, must be the store's own file.
  if (lstatSync(config, { throwIfNoEntry: false })) own(config, "file");
  own(cursorAgentTokenFile(home), "file");
  return { accountId, home };
}

/** Whether `path` is `folder` or lies in it, both read as given. */
function inside(folder: string, path: string): boolean {
  const where = relative(folder, path);
  return where === "" || (!where.startsWith("..") && !isAbsolute(where));
}

function readJson(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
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

/** A protocol message as the session observed it. */
type Rpc = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
};

/** One message the program was sent (`to`) or sent back (`from`), with its process. */
export type Seen = { pid: number; to?: Rpc; from?: Rpc };

/**
 * Each prompt the client sent, with the program's own answer to it: the
 * answer with the prompt's id from the same run of the program, since each
 * run numbers its requests from the start.
 */
export function promptsOf(seen: readonly Seen[]) {
  return seen.flatMap((line) => {
    const sent = line.to;
    if (sent?.method !== "session/prompt") return [];
    const answer = seen.find(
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

/**
 * The program's own runs of a shell command, found by the command it was
 * given (`rawInput.command`, where the protocol puts it), never by words
 * anywhere else in an update; each with whether the program said it
 * completed and the result the app's record kept for that call.
 */
export function commandRuns(
  seen: readonly Seen[],
  entries: readonly { message?: unknown }[],
  command: string,
) {
  const updates = seen.flatMap((line) =>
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

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The programs still at work in `folder` once `waitMs` has passed, each
 * ended by the system's own reading of it, its birth checked before every
 * signal (`endHolder`), and named with how it ended. A folder whose
 * programs cannot be read is named as such, since nothing then shows them gone.
 */
async function endPrograms(folder: string, waitMs: number): Promise<string[]> {
  const until = Date.now() + waitMs;
  for (;;) {
    const reading = await findFolderHolders([folder], { protectDescendants: false });
    if (reading.status !== "checked") return [`the programs in ${folder} were ${reading.status}`];
    if (reading.holders.length === 0) return [];
    if (Date.now() >= until) {
      const ended = await Promise.all(reading.holders.map((holder) => endHolder(holder)));
      return ended.map((program) => `${program.name} (${program.pid}) ${program.outcome}`);
    }
    await sleep(250);
  }
}

/**
 * Keeps a check's evidence in its own folder: what the program was sent
 * and answered, the calls the app's tools answered, the record's entries
 * and the programs found still running, each with the person's home
 * folder's path replaced by `~`.
 */
function keepEvidence(
  folder: string,
  parts: { seen: readonly Seen[]; calls: unknown; record: unknown; left: readonly string[] },
  home: string,
): void {
  const hidden = (text: string) =>
    text.split(JSON.stringify(home).slice(1, -1)).join("~").split(home).join("~");
  writeFileSync(
    join(folder, "acp.jsonl"),
    hidden(parts.seen.map((line) => `${JSON.stringify(line)}\n`).join("")),
  );
  for (const [part, value] of [
    ["calls", parts.calls],
    ["record", parts.record],
    ["left", parts.left],
  ] as const) {
    writeFileSync(join(folder, `${part}.json`), hidden(JSON.stringify(value, null, 2)));
  }
}

/** How long a check may run before it is ended, its programs with it. */
const CHECK_MS = 240_000;
/** How long the sessions and their programs get to end once a check is over. */
const RETIRE_MS = 10_000;

/**
 * A crewmate on a Cursor account: its session factory and spec on the
 * account's home, in a scratch working copy, with the app's real crewmate
 * tool list answering through a stand-in (`calls`), so nothing reaches the
 * person's cards, tasks or project host. The session itself starts and
 * stops the program, and the check sees each message through the
 * session's observer.
 *
 * The check's evidence goes in a folder of its own, made in
 * `evidence.folder` before anything opens: a folder that cannot take it
 * refuses the check before the program starts. `within` runs the check's
 * body for at most `checkMs`, then ends it whether it passed, failed or
 * ran out of time: it closes every session, ends any program still at
 * work in the check's folder, and keeps the evidence, each part whatever
 * became of the other. A program left running or evidence not kept fails
 * the check, beside the body's own failure.
 */
export function liveCrewmate(input: {
  accountId: string;
  home: string;
  program: GrokProgram;
  model: string;
  instructions: string;
  evidence: { folder: string; name: string };
  /** The person's home folder, hidden in the evidence; `HOME` by default, or the system's when unset. */
  personHome?: string;
  isolationWaitMs?: number;
  checkMs?: number;
  /** How long the sessions and their programs get to end once the check is over. */
  retireMs?: number;
}) {
  let evidenceDir: string;
  try {
    evidenceDir = mkdtempSync(join(input.evidence.folder, `${input.evidence.name}-`));
    writeFileSync(
      join(evidenceDir, "check.json"),
      JSON.stringify({ check: input.evidence.name, model: input.model }),
    );
  } catch (caught) {
    throw new Error(
      `${input.evidence.folder} cannot keep the check's evidence: ${(caught as Error).message}`,
    );
  }
  const root = scratchDir("infinitary-cursor-agent-live-");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const seen: Seen[] = [];
  const delegate = crewmateToolDelegate();
  const factory = createCursorAgentSessionFactory({
    clientVersion: "0.0.0-live",
    accountHome: (accountId) => (accountId === input.accountId ? input.home : undefined),
    program: input.program,
    observe: (pid, message: AcpSeen) => seen.push({ pid, ...message } as Seen),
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
  const opening = new Set<Promise<unknown>>();
  let over = false;
  const open = async (resume?: SessionResume) => {
    if (over) throw new Error("the check is over");
    const pending = factory.open(
      resume && spec.shape.turns === "rolling"
        ? { ...spec, shape: { ...spec.shape, record: { ...spec.shape.record, resume } } }
        : spec,
    );
    opening.add(pending);
    let session: ModelSession;
    try {
      session = await pending;
    } finally {
      opening.delete(pending);
    }
    sessions.push(session);
    // A session that opened after the check ended is closed at once.
    if (over) session.dispose();
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    return { session, events };
  };
  const retireMs = input.retireMs ?? RETIRE_MS;
  const closeAll = async (): Promise<string[]> => {
    over = true;
    await Promise.race([Promise.allSettled([...opening]), sleep(retireMs)]);
    await Promise.race([
      Promise.allSettled(
        sessions.map(async (session) => {
          session.dispose();
          await session.closed();
        }),
      ),
      sleep(retireMs),
    ]);
    return endPrograms(root, retireMs);
  };
  /** Ends the check: its sessions and programs first, then its evidence. */
  const end = async (): Promise<{ left: string[]; lost?: string }> => {
    let left: string[];
    try {
      left = await closeAll();
    } catch (caught) {
      left = [`the check's programs could not be read: ${(caught as Error).message}`];
    }
    try {
      // A reopened conversation writes on in the record its first session began.
      const paths = new Set(sessions.flatMap((session) => session.recordPath() ?? []));
      const record = [...paths].flatMap((path) =>
        readSession(path).entries.filter((entry) => entry.type === "message"),
      );
      keepEvidence(
        evidenceDir,
        { seen, calls: delegate.calls, record, left },
        input.personHome ?? hostEnv().HOME ?? homedir(),
      );
    } catch (caught) {
      return { left, lost: (caught as Error).message };
    }
    return { left };
  };
  const within = async <T>(body: () => Promise<T>): Promise<T> => {
    const limitMs = input.checkMs ?? CHECK_MS;
    const running = body();
    running.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      running.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      ),
      new Promise<{ error: unknown }>((done) => {
        timer = setTimeout(
          () => done({ error: new Error(`the check did not finish within ${limitMs / 1000} s`) }),
          limitMs,
        );
      }),
    ]);
    clearTimeout(timer);
    const ended = await end();
    const problems = [
      ...ended.left.map((program) => `left running: ${program}`),
      ...(ended.lost ? [`evidence not kept: ${ended.lost}`] : []),
    ];
    if ("error" in outcome) {
      if (problems.length === 0) throw outcome.error;
      throw new Error(`${(outcome.error as Error).message}; ${problems.join("; ")}`, {
        cause: outcome.error,
      });
    }
    if (problems.length > 0) throw new Error(problems.join("; "));
    return outcome.value;
  };
  return { cwd, evidenceDir, open, delegate, seen: (): readonly Seen[] => seen, within };
}
