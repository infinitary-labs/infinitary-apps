import type { Query, Settings } from "@anthropic-ai/claude-agent-sdk";
import * as m from "@shared/i18n/messages.generated";
import { hostEnv, loginPathCapture } from "../hostEnv";
import type { TaskShell } from "../session/session";
import {
  accessSettingsOf,
  type ClientClaudeAccess,
  carriedAccess,
  claudeSettingsUnread,
  SETTING_ON,
  type TierKeys,
  tierKeys,
} from "./claudeAccess";
import { CLAUDE_AUTH_STATUS_ARGS, type RunClaude, STATUS_TIMEOUT_MS } from "./claudeCli";
import { refusePolicyEscape } from "./claudeCrewShell";
import {
  type IdleClaudeQueryFactory,
  IdleClaudeQueryStopped,
  withIdleClaudeQuery,
} from "./claudeIdleQuery";
import { claudeModePolicy } from "./claudePermissionMode";
import { handedSettings } from "./claudeSettingsFile";

/**
 * How the local Claude command signs in, asked of that command itself
 * before each client the app starts through it (docs/claude-client.md,
 * "Using the local Claude setup"). The command can be a launcher that names
 * its own configuration folder or passes its own `--settings`, neither of
 * which the app can see from outside, and a session is started with no
 * settings source, so anything the terminal's settings file adds to the
 * sign-in has to be handed over or refused.
 *
 * One idle session answers: the client is asked for the settings it loaded
 * (`getSettings`) with the person's own tier in. It runs in the client's
 * `--bare` mode, since a person's session hooks would otherwise run at every
 * read, and with no session kept, since a read that resumes a conversation
 * would otherwise write to it. In that mode the client reads no saved login,
 * so the read needs no hold on the account's store.
 */
export type LocalClaudeSetup = {
  /**
   * The token command, address and headers of the settings file the command
   * reads, handed to each client as `carriedAccess` does. Marked
   * `overridden`, since the command can export an address of its own, which
   * that file outranks in a terminal, and with an `env` even when it is
   * empty, which puts the whole of it in the private file (`handedSettings`):
   * on Windows a token command is otherwise named on the command line. Empty
   * while the file the command passes stays in force (`ownSettings`).
   */
  access: ClientClaudeAccess;
  /**
   * The command passes its own `--settings`, which stays in force. The client
   * keeps only the last one named, so the app's own must reach it another way
   * (`Query.applyFlagSettings`) or they would replace the command's.
   */
  ownSettings: boolean;
  /** Laid over the client's environment: the gateway headers the login shell exports. */
  env: NodeJS.ProcessEnv;
};

export type ReadLocalClaudeSetup = (request: {
  executable: string;
  configDir?: string;
  cwd?: string;
  /** The environment the client's is derived from; absent, the host's. */
  env?: NodeJS.ProcessEnv;
  /** A conversation to open as well; one the command cannot reopen fails with `LocalClaudeConversationGone`. */
  resume?: string;
  stop?: AbortSignal;
  factory?: IdleClaudeQueryFactory<SettingsQuery>;
}) => Promise<LocalClaudeSetup>;

/** The command's sign-in is partly in a settings file its sessions here would not read. */
export class LocalClaudeSettingsUnsupported extends Error {
  constructor() {
    super(m.accountsClaudeLocalSettings());
  }
}

/** The command has no conversation under the id it was asked to resume. */
export class LocalClaudeConversationGone extends Error {
  constructor() {
    super(m.accountsClaudeLocalConversationGone());
  }
}

/** The client answers this request, which the SDK sends but leaves out of its types. */
type SettingsQuery = Pick<Query, "close"> & { getSettings?: () => Promise<unknown> };

/** Sign-ins of a settings file's `env` that a session is never handed. */
const UNPASSED_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];
const UNPASSED_SWITCHES = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
];

export const readLocalClaudeSetup: ReadLocalClaudeSetup = async (request) => {
  const base = request.env ?? hostEnv();
  const { file, command } = await loadedSettings(request, base);
  const setup = setupFrom(file, command, base);
  if (!runsHooks(command)) return setup;
  // A command that names its file after the app's arguments still wins over them.
  const { resume: _asked, ...again } = request;
  const replaced = await loadedSettings({ ...again, settings: setup.access }, base);
  if (runsHooks(replaced.command)) throw new LocalClaudeSettingsUnsupported();
  return setup;
};

type LoadedSettings = { file: unknown; command: unknown };

/** The person's own settings file and the one named last on the command line, as the client loaded them. */
async function loadedSettings(
  request: Parameters<ReadLocalClaudeSetup>[0] & { settings?: ClientClaudeAccess },
  base: NodeJS.ProcessEnv,
): Promise<LoadedSettings> {
  const answer = await withIdleClaudeQuery<SettingsQuery, unknown>(
    {
      executable: request.executable,
      baseEnv: base,
      ...(request.configDir ? { configDir: request.configDir } : {}),
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(request.settings ? { settings: request.settings } : {}),
      // Named even when nobody stops the read, since the read then settles
      // only once its client has exited: the session that follows opens the
      // same conversation.
      stop: request.stop ?? new AbortController().signal,
      ...(request.factory ? { factory: request.factory } : {}),
      timeoutMs: STATUS_TIMEOUT_MS,
      timeoutText: claudeSettingsUnread().message,
      client: {
        settingSources: ["user"],
        persistSession: false,
        extraArgs: { bare: null },
        ...(request.resume ? { resume: request.resume } : {}),
      },
    },
    async (query) => query.getSettings?.(),
  ).catch((caught: unknown) => {
    if (caught instanceof IdleClaudeQueryStopped) throw caught;
    if (request.resume && /No conversation found/i.test(String(caught)))
      throw new LocalClaudeConversationGone();
    // The command's own words can hold a token or a company address: they stay out of the error.
    throw claudeSettingsUnread();
  });
  const sources = sourcesOf(answer);
  const tier = (name: string) => sources.find((each) => each?.source === name)?.settings;
  return { file: tier("userSettings"), command: tier("flagSettings") };
}

function sourcesOf(answer: unknown): ({ source?: unknown; settings?: Settings } | null)[] {
  const sources = (answer as { sources?: unknown } | undefined)?.sources;
  if (!Array.isArray(sources)) throw claudeSettingsUnread();
  return sources;
}

/**
 * `refusePolicyEscape` for a session's client the command started, asked of
 * that client: the command can bring rules in its own `--settings` or
 * `--managed-settings`, or in an organization's policy kept in a folder of
 * its own, which the app's read of this computer's policy never sees, and
 * the idle read above holds no login, without which the client leaves the
 * organization's out. Each source is judged alone, since the app's own
 * `disableAllHooks` stops no managed hook.
 */
export async function refuseLocalPolicyEscape(
  shell: TaskShell | undefined,
  query: SettingsQuery,
): Promise<void> {
  if (!shell?.enter) return;
  for (const each of sourcesOf(await query.getSettings?.()))
    refusePolicyEscape(shell, claudeModePolicy(each?.settings));
}

function setupFrom(file: unknown, command: unknown, base: NodeJS.ProcessEnv): LocalClaudeSetup {
  const own = tierKeys(file);
  const passed = tierKeys(command);
  const replaced = runsHooks(command);
  const ownSettings = command !== undefined && !replaced;
  const missing = (Object.keys(own) as (keyof TierKeys)[]).some((key) => !passed[key]);
  if (
    (command !== undefined && missing) ||
    unpassedSignIns(file).some((key) => !envOf(command)[key]) ||
    (replaced &&
      (unpassedSignIns(command).length > 0 || holdsAny(command, "permissions", "sandbox")))
  )
    throw new LocalClaudeSettingsUnsupported();
  const headers = loginPathCapture()?.claudeKeys?.ANTHROPIC_CUSTOM_HEADERS;
  const handed = accessSettingsOf(ownSettings ? {} : replaced ? passed : own);
  return {
    // With no `--settings` of the app's, a passed file would stay in force.
    access:
      replaced || Object.keys(handed).length > 0
        ? { ...handed, env: { ...handed.env }, overridden: true }
        : handed,
    ownSettings,
    env:
      headers?.trim() && !base.ANTHROPIC_CUSTOM_HEADERS
        ? { ANTHROPIC_CUSTOM_HEADERS: headers }
        : {},
  };
}

/** A settings file whose hooks, or those of a plugin it turns on, the client would run. */
function runsHooks(settings: unknown): boolean {
  return holdsAny(settings, "hooks", "enabledPlugins");
}

function holdsAny(settings: unknown, ...blocks: string[]): boolean {
  const file = (settings ?? {}) as Record<string, unknown>;
  return blocks.some((block) =>
    Object.values(file[block] ?? {}).some((each) =>
      Array.isArray(each) ? each.length > 0 : Boolean(each),
    ),
  );
}

function envOf(settings: unknown): Record<string, unknown> {
  const env = (settings as { env?: unknown } | undefined)?.env;
  return env && typeof env === "object" ? (env as Record<string, unknown>) : {};
}

function unpassedSignIns(file: unknown): string[] {
  const env = envOf(file);
  return [
    ...UNPASSED_KEYS.filter((key) => String(env[key] ?? "").trim() !== ""),
    ...UNPASSED_SWITCHES.filter((key) => SETTING_ON.test(String(env[key] ?? "").trim())),
  ];
}

/**
 * Asks for the sign-in a session would have: the same access and no other
 * source, so the check cannot pass on a sign-in the session would not have.
 * The client reads both arguments only ahead of `auth`.
 */
export async function runLocalClaudeStatus(
  run: RunClaude,
  configDir: string,
  executable: string,
  setup: LocalClaudeSetup,
): ReturnType<RunClaude> {
  const access = carriedAccess(setup.access);
  const flags = await handedSettings(access.settings);
  const settings =
    typeof flags.settings === "string" ? flags.settings : JSON.stringify(flags.settings);
  try {
    return await run(
      [
        ...(settings === "{}" ? [] : ["--settings", settings]),
        "--setting-sources=",
        ...CLAUDE_AUTH_STATUS_ARGS,
      ],
      configDir,
      { executable, env: { ...setup.env, ...access.env } },
    );
  } finally {
    await flags.remove();
  }
}
