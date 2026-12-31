import { randomUUID } from "node:crypto";
import { hostEnv } from "../hostEnv";
import { DshSdkConnection, dshSdkCommand } from "../pi/dshBridge";
import { readDshDefaultModel } from "../pi/dshCatalog";

/**
 * A DeepSeek Harness session started from the app's own side (the first
 * mate's `start_dsh_session` tool): a session of the DSH runtime's own
 * harness, not an Infinitary crewmate - no Infinitary prompt and no
 * Infinitary tools, DSH's profile's default model and its own coding tools.
 *
 * The session is a normal DSH session in `$DSH_HOME/sessions`: it shows in
 * DeepSeek Harness's own session list and, while its turn runs, on the
 * orbit (`dshSessions.ts`). The runtime process is this app's child: it
 * runs the first turn and closes when the turn ends (or when the app
 * quits, its stdin ending).
 */

export type DshSessionStartInput = {
  /** The first prompt of the new session. */
  prompt: string;
  /** The folder the session runs in (its project). */
  cwd: string;
  /** The DSH route, `<provider>/<model>`; the DSH profile's default when absent. */
  model?: string;
};

export type DshSessionStartDeps = {
  /** The environment the DSH runtime starts with; the host's own otherwise. */
  env?: () => NodeJS.ProcessEnv;
  /** A stand-in launch, for tests; the DSH runtime from the environment otherwise. */
  command?: () => Promise<{ command: string; args: string[] }>;
  /** The DSH profile's default route (`provider/model`), read from its own config. */
  defaultModel?: (env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  /** How long the start waits for DSH to title the session. */
  titleWaitMs?: number;
  log?: (line: string) => void;
};

export type DshSessionStarted = {
  /** The DSH session id (`session-<uuid>`). */
  id: string;
  /** Its title, when DSH titled it within the wait. */
  title: string | null;
  cwd: string;
  /** The route it runs on, `<provider>/<model>`. */
  model: string;
};

type Route = { provider: string; id: string };

/** Split a `<provider>/<model>` route; undefined when it names neither. */
function routeOf(route: string): Route | undefined {
  const slash = route.indexOf("/");
  if (slash <= 0 || slash === route.length - 1) return undefined;
  return { provider: route.slice(0, slash), id: route.slice(slash + 1) };
}

/** The DSH profile's default route as `<provider>/<model>`, when its config names one. */
async function defaultRoute(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const model = await readDshDefaultModel(env);
  return model ? `${model.provider}/${model.model}` : undefined;
}

/** The started session's runtime, closed when its first turn ends. */
type Running = { connection: DshSdkConnection; sessionId: string };

const running = new Set<Running>();

/** Ends every runtime this app started for a first-mate session (the app's quit). */
export function stopStartedDshSessions(): void {
  for (const each of running) each.connection.close();
  running.clear();
}

/**
 * Start a DeepSeek Harness session with a prompt: the session exists and its
 * first turn runs in a DSH runtime on this computer. Returns once the
 * session is created (its id and title); the turn goes on in the background
 * and the runtime closes when it ends.
 */
export async function startDshSession(
  input: DshSessionStartInput,
  deps: DshSessionStartDeps = {},
): Promise<DshSessionStarted> {
  const env = deps.env?.() ?? hostEnv();
  const route = routeOf(input.model ?? (await (deps.defaultModel ?? defaultRoute)(env)) ?? "");
  if (!route) {
    // i18n-exempt: a refusal served to the first mate, never shown to a person
    throw new Error(
      "No DSH model to start the session on: the DSH profile names no default model, and no model was given.",
    );
  }
  const command = deps.command ? await deps.command() : await dshSdkCommand(env);
  const connection = new DshSdkConnection(command.command, command.args, env);
  const sessionId = `session-${randomUUID()}`;
  let title: string | null = null;
  let titled: () => void = () => {};
  const gotTitle = new Promise<void>((resolve) => {
    titled = resolve;
  });
  let turnEnded: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    turnEnded = resolve;
  });
  connection.onStderr((line) => deps.log?.(`dsh: ${line}`));
  connection.onNotification((method, params) => {
    const value = params as
      | {
          sessionId?: string;
          event?: { type?: string; data?: { title?: string } };
          status?: string;
        }
      | undefined;
    if (value?.sessionId !== undefined && value.sessionId !== sessionId) return;
    if (method === "session.event" && value?.event?.type === "session/title") {
      if (typeof value.event.data?.title === "string") {
        title = value.event.data.title;
        titled();
      }
      return;
    }
    if (method === "session.event" && value?.event?.type === "turn/end") turnEnded();
    if (method === "session.status" && value?.status === "idle") turnEnded();
  });
  const entry: Running = { connection, sessionId };
  running.add(entry);
  const finish = () => {
    if (!running.delete(entry)) return;
    connection.close();
  };
  void ended.then(finish);
  try {
    await connection.request("initialize", {
      cwd: input.cwd,
      provider: route.provider,
      model: route.id,
    });
    await connection.request("session/query", {
      sessionId,
      contentBlocks: [{ type: "text", text: input.prompt }],
    });
  } catch (error) {
    running.delete(entry);
    await connection.kill();
    throw error instanceof Error ? error : new Error(String(error));
  }
  const wait = deps.titleWaitMs ?? 8_000;
  await Promise.race([
    gotTitle,
    ended,
    new Promise<void>((resolve) => setTimeout(resolve, wait).unref?.()),
  ]);
  return { id: sessionId, title, cwd: input.cwd, model: `${route.provider}/${route.id}` };
}
