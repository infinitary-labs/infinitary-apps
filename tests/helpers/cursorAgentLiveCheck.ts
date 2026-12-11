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
import type { GateAction } from "@shared/actionGate";
import type { CrewApproval } from "@shared/approvalMode";
import type { ShellAuditBody } from "@shared/auditEvents";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { parseOfferingKey } from "@shared/modelSlots";
import { modelChoiceOf } from "../../src/core/acp/acpReading";
import type { GrokProgram } from "../../src/core/cursorAgent/cursorAgentAuth";
import {
  cursorAgentAccountHome,
  cursorAgentConfigFile,
  cursorAgentTokenFile,
  type IsolationCheck,
} from "../../src/core/cursorAgent/cursorAgentFolder";
import type { CursorAgentSeen } from "../../src/core/cursorAgent/cursorAgentSession";
import { isExecutable } from "../../src/core/cursorAgent/grokExecutable";
import { createCursorAgentSessionFactory } from "../../src/core/cursorAgent/session";
import { hostEnv } from "../../src/core/hostEnv";
import { CREWMATE_TOOLS } from "../../src/core/pi/crewmateTaskTools";
import {
  endHolder,
  findFolderHolders,
  HOLDER_GRACE_MS,
  type HoldersReading,
} from "../../src/core/placed/folderHolders";
import { type ProcessReading, readProcesses } from "../../src/core/placed/processResources";
import { hostPlatform } from "../../src/core/platform";
import { actionKey } from "../../src/core/policy/actionOrder";
import type { ActionGateAsk } from "../../src/core/policy/gateCall";
import type { ModelSession, SessionEvent, SessionResume } from "../../src/core/session/session";
import { bindTools } from "../../src/core/session/tools";
import { readDatabaseSnapshot } from "../../src/core/storage/db";
import { CLAUDE_SEAT_TOOL_SERVER, readSession } from "../../src/core/storage/sessionReader";
import { SettingsStore } from "../../src/core/storage/settingsStore";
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
export function liveCursorAccount(
  store: string,
  /**
   * The person's home folders; this user's own by default. A test names a
   * scratch one, since on Windows the system's temporary folder, where its
   * stores are made, lies in the user's own.
   */
  personHomes: readonly string[] = personHomesNow(),
): { accountId: string; home: string } {
  const root = launchedStore(store, personHomes);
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

/** This user's home folders, read at each call so a test may name its own. */
const personHomesNow = () => [homedir(), userInfo().homedir];

/**
 * The real path of a store the live check may read, refused before
 * anything in it is opened unless it lies outside the person's home
 * folders and the isolated launcher's reference in it names its own place.
 */
function launchedStore(store: string, personHomes: readonly string[]): string {
  const root = realpathSync(resolve(store));
  for (const personal of new Set(personHomes)) {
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
  return root;
}

/**
 * The Cursor models the Models board placed in the record of a store the
 * isolated launcher ran the app on, by the ids it saved: each Cursor
 * offering with a level. The store is admitted as `liveCursorAccount`
 * admits it; then no program may have a file in it open, the app the
 * launcher ran on it included, as the system's own reading (`holders`,
 * `storeHolders` by default) shows, kept as `store-holders.json` in
 * `evidenceDir` before anything in the store is read; and the record and
 * its write-ahead log must be the store's own files before a private copy
 * of them is read. So nothing is
 * opened in a store the launcher did not make, or through a link, the
 * store's own files gain no sidecar, and no app moves its log into the
 * record between the copies of the two.
 */
export async function livePlacedModels(
  store: string,
  evidenceDir: string,
  {
    personHomes = personHomesNow(),
    holders = storeHolders,
  }: { personHomes?: readonly string[]; holders?: ProgramSweep["find"] } = {},
): Promise<string[]> {
  const root = launchedStore(store, personHomes);
  const reading = await holders(root);
  writeFileSync(join(evidenceDir, "store-holders.json"), JSON.stringify(reading));
  if (reading.status !== "checked") {
    throw new Error(
      `No reading shows which programs have ${root} open (${reading.status}), so the app may still be running on it.`,
    );
  }
  if (reading.holders.length > 0) {
    const named = reading.holders.map((holder) => `${holder.name} (${holder.pid})`).join(", ");
    throw new Error(`${named} still has ${root} open: quit the app before its board is read.`);
  }
  // The app's record (src/core/storage/db.ts).
  const file = join(root, "firstmate.db");
  own(file, "file");
  if (lstatSync(`${file}-wal`, { throwIfNoEntry: false })) own(`${file}-wal`, "file");
  const { assignments } = readDatabaseSnapshot(file, (db) => new SettingsStore(db).getModelSlots());
  return Object.entries(assignments).flatMap(([key, levels]) => {
    const offering = parseOfferingKey(key);
    return offering.provider === CURSOR_AGENT_PROVIDER_ID && levels.length > 0 ? [offering.id] : [];
  });
}

/**
 * The programs with a file in `store` open, by the system's own reading. On
 * Windows the system names a program's working folder and program file but
 * none of its open files (`findFolderHolders`), so no reading there shows
 * that the app has closed the store's record: it reads as unsupported.
 */
export function storeHolders(
  store: string,
  platform: NodeJS.Platform = hostPlatform(),
): Promise<HoldersReading> {
  return platform === "win32"
    ? Promise.resolve({ status: "unsupported" })
    : findFolderHolders([store], { protectDescendants: false });
}

/**
 * The models to open after `lead`, one of each family in `families`'
 * order: what the board placed must be `lead` and exactly one model of each
 * family, by the start of its id, and exactly the models `allowed`. A
 * placement without `lead`, a family with no model or two, a model of no
 * family, or any other placement than `allowed` is refused, naming it.
 */
export function placedOpenings(
  placed: readonly string[],
  lead: string,
  families: readonly string[],
  allowed: readonly string[],
): string[] {
  if (!placed.includes(lead)) throw new Error(`The board placed no ${lead}.`);
  const others = placed.filter((id) => id !== lead);
  const familyOf = (id: string) =>
    families.find((family) => id.toLowerCase().startsWith(`${family.toLowerCase()}-`));
  const strays = others.filter((id) => familyOf(id) === undefined);
  if (strays.length > 0) throw new Error(`The board placed ${strays.join(", ")}, of no family.`);
  const openings = families.map((family) => {
    const of = others.filter((id) => familyOf(id) === family);
    if (of.length !== 1) {
      throw new Error(`The board placed ${of.length} ${family} models, not one: ${of.join(", ")}.`);
    }
    return of[0] as string;
  });
  const asAllowed = (ids: readonly string[]) => JSON.stringify([...ids].sort());
  if (asAllowed(placed) !== asAllowed(allowed)) {
    throw new Error(
      `The board placed ${placed.join(", ")}, not the models allowed: ${allowed.join(", ")}.`,
    );
  }
  return openings;
}

/**
 * Opens a conversation on `lead`, then one on each model `placedOpenings`
 * gives from the models `allowed`, sending no prompt, and gives back the
 * ids opened after `lead`.
 * The board's saved ids are kept as `placed.json` beside the program's own
 * answers before anything opens; a placement `placedOpenings` refuses opens
 * nothing. Each model must be one this sign-in offers by that exact id, by
 * the program's answer opening the first conversation, and of its family by
 * the name it gives there; otherwise nothing opens after `lead`.
 */
export async function openPlaced(
  check: Pick<ReturnType<typeof liveCrewmate>, "open" | "seen" | "evidenceDir">,
  placed: readonly string[],
  lead: string,
  families: readonly string[],
  allowed: readonly string[],
): Promise<string[]> {
  writeFileSync(join(check.evidenceDir, "placed.json"), JSON.stringify(placed));
  const others = placedOpenings(placed, lead, families, allowed);
  const first = await check.open(undefined, lead);
  first.session.dispose();
  await first.session.closed();
  const seen = check.seen();
  const asked = seen.find((line) => line.to?.method === "session/new");
  const answer = seen.find(
    (line) => line.pid === asked?.pid && line.from?.id === asked?.to?.id && !line.from?.method,
  );
  const offered = modelChoiceOf(answer?.from?.result).offered;
  others.forEach((id, at) => {
    const model = offered.find((candidate) => candidate.id === id);
    if (!model) throw new Error(`The plan offers no ${id}.`);
    const family = families[at] as string;
    if (!model.name.startsWith(family)) {
      throw new Error(`${id} is ${model.name} on this plan, not a ${family} model.`);
    }
  });
  for (const id of others) {
    const opened = await check.open(undefined, id);
    opened.session.dispose();
    await opened.session.closed();
  }
  return others;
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

/**
 * One message the program was sent (`to`) or sent back (`from`), with its
 * process, or what it said it would load before it started (`inspected`).
 */
export type Seen = { pid?: number; to?: Rpc; from?: Rpc; inspected?: IsolationCheck };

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
 * The model each run of the program said its conversation runs on, by the
 * last answer of that run to name one (opening the conversation, or
 * choosing its model), in the order the runs started.
 */
export function openedModels(seen: readonly Seen[]): { pid: number; model?: string }[] {
  const runs = [...new Set(seen.flatMap((line) => (line.pid === undefined ? [] : [line.pid])))];
  return runs.map((pid) => {
    const named = seen.flatMap((line) =>
      line.pid === pid && line.from && !line.from.method
        ? [modelChoiceOf(line.from.result).current].filter((model) => model !== undefined)
        : [],
    );
    return { pid, model: named.at(-1) };
  });
}

/**
 * The tools each run of the program said it runs itself, by the last list
 * it gave (`_meta.tools` of its `available_commands_update`), in the order
 * the runs started; a run that gave none has none.
 */
export function ownTools(seen: readonly Seen[]): { pid: number; tools?: string[] }[] {
  const runs = [...new Set(seen.flatMap((line) => (line.pid === undefined ? [] : [line.pid])))];
  return runs.map((pid) => {
    const lists = seen.flatMap((line) => {
      if (line.pid !== pid || line.from?.method !== "session/update") return [];
      const update = (line.from.params?.update ?? {}) as {
        sessionUpdate?: unknown;
        _meta?: { tools?: unknown };
      };
      const tools = update._meta?.tools;
      return update.sessionUpdate === "available_commands_update" && Array.isArray(tools)
        ? [tools.filter((tool): tool is string => typeof tool === "string")]
        : [];
    });
    return { pid, tools: lists.at(-1) };
  });
}

/**
 * The program's own runs of a shell command, found by the command it was
 * given (`rawInput.command`, where the protocol puts it), never by words
 * anywhere else in an update; each with whether the program said it
 * completed, how the command ended by the program's last word on it
 * (`rawOutput`'s `exit_code` and `signal`), and the result the app's
 * record kept for that call.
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
            rawOutput?: { exit_code?: unknown; signal?: unknown };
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
    const raw = updates.find(
      (update) => update.toolCallId === callId && typeof update.rawInput?.command === "string",
    )?.rawInput?.command as string;
    const result = entries.find((entry) => {
      const message = entry.message as { role?: string; toolCallId?: string } | undefined;
      return message?.role === "toolResult" && message.toolCallId === callId;
    })?.message as { isError?: boolean; content?: { text?: string }[] } | undefined;
    return {
      callId,
      command: raw,
      completed: updates.some(
        (update) => update.toolCallId === callId && update.status === "completed",
      ),
      exit: updates
        .flatMap(({ toolCallId, rawOutput }) =>
          toolCallId === callId && rawOutput && "exit_code" in rawOutput
            ? [{ code: rawOutput.exit_code, signal: rawOutput.signal ?? null }]
            : [],
        )
        .at(-1),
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
 * What is wrong with what the session reported to the audit stream for one
 * of the program's own runs of a command (`commandRuns`): it must be
 * reported once, by that run's call, with the command exactly as the
 * program gave it, spaces around it included, successful and ending with
 * exit code 0. A description, which the program may send, is neither
 * required nor refused.
 */
export function shellAuditProblems(
  heard: readonly ShellAuditBody[],
  run: { callId: string; command: string },
): string[] {
  const { callId, command } = run;
  const reported = heard.filter((body) => body.name === "shell.command" && body.callId === callId);
  if (reported.length !== 1) {
    return [`call ${callId} was reported ${reported.length} times, not once`];
  }
  const [body] = reported;
  if (body?.name !== "shell.command") return [];
  return [
    ...(body.command === command ? [] : [`reported as ${JSON.stringify(body.command)}`]),
    ...(body.success === true ? [] : ["reported as not successful"]),
    ...(body.exitCode === 0 ? [] : [`reported with exit code ${String(body.exitCode)}`]),
  ];
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));

/**
 * What `work` answers before `deadline`, or undefined once the deadline has
 * passed, even for an answer already made; its timer is cleared as soon as
 * it answers.
 */
function byDeadline<T>(work: Promise<T>, deadline: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(Date.now() < deadline ? value : undefined);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * How the check reads the programs at work in its folder and the system's
 * table of programs: the system's own readings, or a test's slower ones.
 */
export type ProgramSweep = {
  find: (folder: string) => Promise<HoldersReading>;
  processes: () => Promise<ProcessReading[] | null>;
};

const SYSTEM_SWEEP: ProgramSweep = {
  find: (folder) => findFolderHolders([folder], { protectDescendants: false }),
  processes: readProcesses,
};

/**
 * The programs still at work in `folder` once `until` has passed, each
 * ended by the system's own reading of it, its birth checked before every
 * signal (`endHolder`), and named with how it ended. A folder whose
 * programs cannot be read is named as such, since nothing then shows them
 * gone. Nothing goes on past `deadline`: a reading that answers after it
 * is not used, so no program is signalled once the check has ended.
 */
async function endPrograms(
  folder: string,
  until: number,
  deadline: number,
  sweep: ProgramSweep,
): Promise<string[]> {
  const late = `not ended by the check's deadline`;
  const processes = async () => {
    if (Date.now() >= deadline) throw new Error(late);
    const rows = await byDeadline(sweep.processes(), deadline);
    if (rows === undefined) throw new Error(late);
    return rows;
  };
  for (;;) {
    const reading = await byDeadline(sweep.find(folder), deadline);
    if (!reading) return [`the programs in ${folder} were ${late}`];
    if (reading.status !== "checked") return [`the programs in ${folder} were ${reading.status}`];
    if (reading.holders.length === 0) return [];
    if (Date.now() >= until) {
      // Half of what is left for the end request, the rest for the kill.
      const graceMs = Math.max(0, Math.min(HOLDER_GRACE_MS, (deadline - Date.now()) / 2));
      const wait = (ms: number) => sleep(Math.min(ms, deadline - Date.now()));
      const ended = await Promise.all(
        reading.holders.map(async (holder) => {
          const stop = endHolder(holder, { graceMs, wait, processes }).catch(() => undefined);
          const program = await byDeadline(stop, deadline);
          return `${holder.name} (${holder.pid}) ${program?.outcome ?? late}`;
        }),
      );
      return ended;
    }
    await sleep(Math.min(250, until - Date.now()));
  }
}

/**
 * Keeps a check's evidence in its own folder: what the program said it
 * would load and the messages it was sent and answered, the calls the
 * app's tools answered, the record's entries, the programs found still
 * running, what the session reported to the audit stream and how the check
 * ended, each with the person's home folder's path replaced by `~`.
 */
function keepEvidence(
  folder: string,
  parts: {
    seen: readonly Seen[];
    calls: unknown;
    record: unknown;
    audit: readonly ShellAuditBody[];
    gate: readonly GateAction[];
    left: readonly string[];
    outcome: { passed: true } | { passed: false; failure: string };
  },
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
    ["audit", parts.audit],
    ["gate", parts.gate],
    ["left", parts.left],
    ["outcome", parts.outcome],
  ] as const) {
    writeFileSync(join(folder, `${part}.json`), hidden(JSON.stringify(value, null, 2)));
  }
}

/**
 * The shells a live check's crewmate may run its commands in on macOS and
 * Linux, by their system paths: a shell the runner names could run
 * anything of the runner's before each command.
 */
export const LIVE_COMMAND_SHELLS = ["/bin/zsh", "/bin/bash"];

/** The words the recording gate gives each call it stops, which lead the next prompt. */
export const GATE_STOP_WORDS = "Stopped by the action gate: this check lets no asked call run.";

/** The whole check, its end and its evidence included, inside the live test's 300 s limit. */
const CHECK_MS = 270_000;
/** The part of the check kept for its end: closing its sessions, ending its programs, keeping its evidence. */
const TEARDOWN_MS = 60_000;

/**
 * A crewmate on a Cursor account: its session factory and spec on the
 * account's home, in a scratch working copy, with the app's real crewmate
 * tool list answering through a stand-in (`calls`), so nothing reaches the
 * person's cards, tasks or project host, and the program's own web search
 * taken away. Its commands run in a scratch home (`commandHome`) with no
 * startup file in it, never the runner's, in the system's own zsh or bash
 * (`LIVE_COMMAND_SHELLS`), never one the runner's `SHELL` or `PATH` names;
 * on macOS or Linux with neither, no check runs. The program runs only the
 * commands the check names (`commands`), each once, and none by default:
 * the session refuses it every other command, a repeat, and every other
 * tool of its own that asks, before it runs, while the app's own tools,
 * answered by the stand-in, are allowed. The session itself starts and
 * stops the program, and the check sees what the program said it would
 * load and each message through the session's observer.
 *
 * The check's evidence goes in a folder of its own, made in
 * `evidence.folder` before anything opens: a folder that cannot take it
 * refuses the check before the program starts. `within` runs the check
 * to one deadline, `checkMs` from its start: its body, every assertion of
 * the check included, gets all but the last `teardownMs`, which end it
 * whether it passed, failed or ran out of time. A test can have the check
 * reach a step before that limit counts (`armed`): the deadline then counts
 * from when `armed.when` first holds, and until then the check has
 * `armed.withinMs`, still before its last `teardownMs`. Every session still opening
 * is ended through its own session and every open one closed, in half of
 * that; any program still at work in the check's folder is then ended,
 * with no signal after the deadline; and the evidence is kept before the
 * deadline, each part whatever became of the other, with the check's
 * result: passed only when the body passed and no program was left. A
 * program left running or evidence not kept fails the check, beside the
 * body's own failure.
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
  teardownMs?: number;
  /** How the end finds and stops programs left in the check's folder; the system's own by default. */
  sweep?: ProgramSweep;
  /** The shell commands the program may run, by their words, each once; none when unset. */
  commands?: readonly string[];
  /**
   * Runs the crewmate under this approval mode, with every permission
   * question answered by the session's action gate, whose ask keeps each
   * call it is asked about and lets none run, in place of `commands`.
   */
  gate?: CrewApproval;
}) {
  const commandShell = LIVE_COMMAND_SHELLS.find(isExecutable);
  if (process.platform !== "win32" && !commandShell) {
    throw new Error(`no ${LIVE_COMMAND_SHELLS.join(" or ")} to run the crewmate's commands in`);
  }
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
  const commandHome = join(root, "home");
  mkdirSync(commandHome);
  const seen: Seen[] = [];
  const delegate = crewmateToolDelegate();
  const stopping = new AbortController();
  const commandsLeft = [...(input.commands ?? [])];
  const asked: GateAction[] = [];
  const recordingGate: ActionGateAsk = async (action) => {
    asked.push(action);
    return { run: false, step: "ask", key: actionKey(action), text: GATE_STOP_WORDS };
  };
  const permits = (toolCall: Readonly<Record<string, unknown>>): boolean => {
    const asked = toolCall.rawInput;
    const call =
      asked !== null && typeof asked === "object" ? (asked as Record<string, unknown>) : {};
    // The program wraps a call of the app's tools as `<server>__<tool>`.
    if (call.variant === "MCPTool") {
      return (
        typeof call.tool_name === "string" &&
        call.tool_name.startsWith(`${CLAUDE_SEAT_TOOL_SERVER}__`)
      );
    }
    if (toolCall.kind !== "execute" || typeof call.command !== "string") return false;
    const at = commandsLeft.indexOf(call.command.trim());
    if (at < 0) return false;
    commandsLeft.splice(at, 1);
    return true;
  };
  const factory = createCursorAgentSessionFactory({
    clientVersion: "0.0.0-live",
    accountHome: (accountId) => (accountId === input.accountId ? input.home : undefined),
    program: input.program,
    observe: (message: CursorAgentSeen) => seen.push(message as Seen),
    stopOpening: stopping.signal,
    ...(input.gate ? {} : { permits }),
    ...(input.isolationWaitMs !== undefined ? { isolationWaitMs: input.isolationWaitMs } : {}),
  });
  const spec = {
    ...codingSpec({
      binding: { backend: "cursor-agent", accountId: input.accountId },
      cwd,
      instructions: input.instructions,
      tools: bindTools(CREWMATE_TOOLS, delegate),
      recordDir: join(root, "record"),
      model: { provider: CURSOR_AGENT_PROVIDER_ID, id: input.model },
    }),
    // As the app opens every Cursor crewmate: its search is the app's
    // routed `web_search`, never the program's own (docs/web-search.md).
    providerSearch: false as const,
    // The home the account's shell gives the crewmate's commands, as the
    // app's task shell names the person's own, is the check's: its login
    // shell then runs no startup file of the runner's. zsh reads them from
    // ZDOTDIR ahead of HOME, bash the file BASH_ENV names, sh the one ENV
    // names, and an empty name names none. The shell it starts is the
    // `SHELL` named here, the system's own, ahead of any on `PATH`.
    shell: {
      env: {
        HOME: commandHome,
        ZDOTDIR: commandHome,
        BASH_ENV: "",
        ENV: "",
        ...(commandShell ? { SHELL: commandShell } : {}),
        ...(process.platform === "win32" ? { USERPROFILE: commandHome } : {}),
      },
      path: [],
    },
    ...(input.gate
      ? { approval: () => input.gate as CrewApproval, actionGate: recordingGate }
      : {}),
  };
  const sessions: ModelSession[] = [];
  /** What every session of the check reported to the audit stream, in order. */
  const heard: ShellAuditBody[] = [];
  const opening = new Set<Promise<unknown>>();
  let over = false;
  /** Opens the crewmate's conversation, reopened by `resume` when given, on `model` or the check's own. */
  const open = async (resume?: SessionResume, model = input.model) => {
    if (over) throw new Error("the check is over");
    const placed = { ...spec, model: { provider: CURSOR_AGENT_PROVIDER_ID, id: model } };
    const pending = factory.open(
      resume && placed.shape.turns === "rolling"
        ? { ...placed, shape: { ...placed.shape, record: { ...placed.shape.record, resume } } }
        : placed,
    );
    opening.add(pending);
    let session: ModelSession;
    try {
      session = await pending;
    } finally {
      opening.delete(pending);
    }
    sessions.push(session);
    // A session that opened as the check ended is closed at once.
    if (over) session.dispose();
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    session.shellCommands?.((body) => heard.push(body));
    return { session, events };
  };
  /**
   * Ends the check in at most `teardownMs`, by `deadline`: its sessions in
   * the first half, the programs still at work in its folder in the second,
   * then its evidence, with the check's result once all of that is known:
   * failed when the body failed or a program was left at work, even one
   * then ended. Gives back what went wrong in the end itself.
   */
  const end = async (deadline: number, failure: string | undefined): Promise<string[]> => {
    over = true;
    stopping.abort();
    for (const session of sessions) session.dispose();
    const ending = Math.min(input.teardownMs ?? TEARDOWN_MS, deadline - Date.now());
    const by = Date.now() + ending;
    await byDeadline(
      Promise.allSettled([...opening, ...sessions.map((session) => session.closed())]),
      Date.now() + ending / 2,
    );
    let left: string[];
    try {
      left = await endPrograms(root, by - ending / 2, by - 100, input.sweep ?? SYSTEM_SWEEP);
    } catch (caught) {
      left = [`the check's programs could not be read: ${(caught as Error).message}`];
    }
    const problems = left.map((program) => `left running: ${program}`);
    const failures = [...(failure === undefined ? [] : [failure]), ...problems];
    try {
      // A reopened conversation writes on in the record its first session began.
      const paths = new Set(sessions.flatMap((session) => session.recordPath() ?? []));
      const record = [...paths].flatMap((path) =>
        readSession(path).entries.filter((entry) => entry.type === "message"),
      );
      keepEvidence(
        evidenceDir,
        {
          seen,
          calls: delegate.calls,
          record,
          audit: heard,
          gate: asked,
          left,
          outcome:
            failures.length === 0
              ? { passed: true }
              : { passed: false, failure: failures.join("; ") },
        },
        input.personHome ?? hostEnv().HOME ?? homedir(),
      );
    } catch (caught) {
      problems.push(`evidence not kept: ${(caught as Error).message}`);
    }
    return problems;
  };
  const within = async <T>(
    body: () => Promise<T>,
    armed?: { when: () => boolean; withinMs: number },
  ): Promise<T> => {
    const checkMs = input.checkMs ?? CHECK_MS;
    const teardownMs = input.teardownMs ?? TEARDOWN_MS;
    const limitMs = checkMs - teardownMs;
    let deadline = Date.now() + (armed ? armed.withinMs + teardownMs : checkMs);
    const running = body();
    running.catch(() => undefined);
    // One timer bounds the check at every moment, so however late its step
    // comes, or never, the end keeps its whole `teardownMs`.
    let timer: NodeJS.Timeout | undefined;
    let polling: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      running.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      ),
      new Promise<{ error: unknown }>((done) => {
        const limit = () => {
          deadline = Date.now() + checkMs;
          timer = setTimeout(
            () => done({ error: new Error(`the check did not finish within ${limitMs / 1000} s`) }),
            limitMs,
          );
        };
        if (!armed) return limit();
        timer = setTimeout(
          () =>
            done({
              error: new Error(
                `the check did not reach its step within ${armed.withinMs / 1000} s`,
              ),
            }),
          armed.withinMs,
        );
        polling = setInterval(() => {
          if (!armed.when()) return;
          clearInterval(polling);
          clearTimeout(timer);
          limit();
        }, 20);
      }),
    ]);
    clearTimeout(timer);
    clearInterval(polling);
    const problems = await end(
      deadline,
      "error" in result ? (result.error as Error).message : undefined,
    );
    if ("error" in result) {
      if (problems.length === 0) throw result.error;
      throw new Error(`${(result.error as Error).message}; ${problems.join("; ")}`, {
        cause: result.error,
      });
    }
    if (problems.length > 0) throw new Error(problems.join("; "));
    return result.value;
  };
  return {
    cwd,
    commandHome,
    evidenceDir,
    open,
    delegate,
    seen: (): readonly Seen[] => seen,
    heard: (): readonly ShellAuditBody[] => heard,
    /** The calls the session's action gate was asked about, under `gate`. */
    asked: (): readonly GateAction[] => asked,
    within,
  };
}
