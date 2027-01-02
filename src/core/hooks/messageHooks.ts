import { createHash } from "node:crypto";
import type { GateRuntime } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { gateAction } from "../policy/actionKinds";
import type { ModelSession, SessionEvent, SessionImage, SessionSpec } from "../session/session";
import { endOf, hookAction } from "./hookStep";
import { messageAnswer, promptInput } from "./hookWire";

/**
 * The hooks at each message a crewmate gets (docs/hooks.md, "At a message"):
 * Claude Code's `UserPromptSubmit`. They only add words: what a hook prints, or
 * returns as `additionalContext`, leads the message the crewmate reads next, as
 * "A hook added: ...". A block, any other non-zero exit and a hook that does
 * not finish write a hook line on the task's timeline, and the message goes on
 * as it was, so no brief or steer is ever held or lost to a hook. Every hook at
 * the message runs at once, as the hooks at a call do (`hookStep.ts`).
 */

/** Where a crewmate's message hooks run: its hooks, working copy and runtime, and the home's gate that records a line. */
export type MessageHooksAt = {
  hooks: NonNullable<SessionSpec["hooks"]>;
  cwd: string;
  runtime: GateRuntime;
  ask?: SessionSpec["actionGate"];
};

/** The session's own facts a hook reads. */
type Conversation = Pick<ModelSession, "sessionId" | "recordPath">;

/** The hooks that run at each message. */
export function messageRuns(runs: readonly HookRun[]): HookRun[] {
  return runs.filter((hook) => hook.event === "UserPromptSubmit");
}

/** Runs the `UserPromptSubmit` hooks on a message's own words, and answers the words they add. */
export async function beforeMessage(
  at: MessageHooksAt,
  conversation: Conversation,
  prompt: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const run = messageRuns(at.hooks.runs());
  if (run.length === 0) return [];
  // A Claude conversation's record is the client's own transcript, in the shape a hook reads.
  const transcriptPath = at.runtime === "claude" ? conversation.recordPath() : undefined;
  const input = promptInput({
    cwd: at.cwd,
    sessionId: conversation.sessionId,
    ...(transcriptPath ? { transcriptPath } : {}),
    prompt,
  });
  const context = { ...at.hooks.context, cwd: at.cwd, ...(signal ? { signal } : {}) };
  // Nothing here stops anything, so every hook runs.
  const answers = await Promise.all(
    run.map(async (hook) => ({ hook, answer: messageAnswer(await endOf(hook, input, context)) })),
  );
  if (signal?.aborted) return [];
  const held = answers.flatMap(({ hook, answer }) =>
    answer.kind === "recorded" ? [{ hook: hook.name, line: `${hook.name}: ${answer.words}` }] : [],
  );
  if (held.length > 0)
    // The home keeps the line on the task's timeline; the message goes on whatever it answers.
    void at
      .ask?.({
        ...gateAction(at.runtime, "UserPromptSubmit", {}, undefined),
        hook: hookAction("note", {
          hook: held.map(({ hook }) => hook).join(", "),
          words: held.map(({ line }) => line).join("\n"),
        }),
      })
      .catch(() => undefined);
  return answers.flatMap(({ answer }) => (answer.kind === "context" ? [answer.words] : []));
}

// i18n-exempt: served to the crewmate's model, and shown in the Crewmate tab as the crewmate read it, as the tab shows other served text
const HOOK_ADDED = "A hook added: ";
// i18n-exempt: served to the crewmate's model, never shown
const HOOK_ENDS = "\n(End of what the hook added.)";

/** One hook's words as the crewmate reads them, where they start. */
export function hookAddedLine(words: string): string {
  return `${HOOK_ADDED}${words}`;
}

/**
 * A message led by the words hooks added, as the crewmate reads it: each
 * hook's words between a line that starts them and one that ends them, so
 * words of several paragraphs are never read as the message's own.
 */
export function ledBy(words: readonly string[], text: string): string {
  if (words.length === 0) return text;
  const lead = words.map((each) => `${hookAddedLine(each)}${HOOK_ENDS}`).join("\n\n");
  return text ? `${lead}\n\n${text}` : lead;
}

/**
 * A message as a session recorded it, read apart (`ledBy`): the words each
 * hook added, and the message as the app handed it, which the record notes
 * its read by. One not led by hooks' words is all its own.
 */
export function unled(recorded: string): { added: string[]; text: string } {
  const added: string[] = [];
  let rest = recorded;
  while (rest.startsWith(HOOK_ADDED)) {
    const end = rest.indexOf(HOOK_ENDS);
    if (end < 0) return { added: [], text: recorded };
    added.push(rest.slice(HOOK_ADDED.length, end));
    rest = rest.slice(end + HOOK_ENDS.length);
    if (rest.startsWith("\n\n")) rest = rest.slice(2);
    else if (rest !== "") return { added: [], text: recorded };
  }
  return { added, text: rest };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** How many led inputs' hashes are kept for their reads; far more than a turn hands at once. */
const LED_KEPT = 64;

/** A steer stopped while its hooks ran: its owner keeps its words, as for a steer the session refused. */
export class StoppedBeforeHooksAnswered extends Error {
  constructor() {
    // i18n-exempt: an internal failure its owner reads, never shown
    super("The steer was stopped before its message hooks answered.");
  }
}

/**
 * The session with its message hooks run around each input: an input that
 * names its message's own words (`hookPrompt`) runs the `UserPromptSubmit`
 * hooks on them first. One that names none, the app's own, such as the
 * note after a fold, runs none. Inputs reach the session in the order they
 * came, and one with no hook to run while none runs reaches it at once, as
 * without this step. A steer of the app's own reaches it at once whatever
 * waits: the app's input into a running turn goes ahead of the steers still
 * queued (`steerFirst`).
 */
class MessageStep {
  /** Inputs between their arrival and their delivery, which later ones wait behind. */
  private waiting = 0;
  private queue: Promise<void> = Promise.resolve();
  /** Stopped by the session's stop or let-go: hooks still running end, and their inputs go unread. */
  private stopping = new AbortController();
  /** The last prompt was stopped before its hooks answered, so its session never read it. */
  private unread = false;
  /**
   * An input led by hooks' words, by that text's hash, to its words alone
   * and their hash: the owner matches its session's read of an input, and a
   * steer it takes back undelivered, to the words it handed (`input_read`,
   * `takeUndeliveredSteers`).
   */
  private readonly led = new Map<string, { text: string; sha: string }>();
  /**
   * Steers still waiting on hooks, by their words as handed: the turn's end
   * takes each back as undelivered (`takeWaitingSteers`), and one taken back
   * is never sent, so the next turn carries it once.
   */
  private readonly waitingSteers = new Set<{ text: string; taken: AbortController }>();
  constructor(
    private readonly session: ModelSession,
    private readonly at: MessageHooksAt,
  ) {}

  /** Stops every hook still running; their inputs go unread. */
  stop(): void {
    this.stopping.abort();
    this.stopping = new AbortController();
    // A stopped steer throws to its owner, which takes its rows back itself.
    this.waitingSteers.clear();
  }

  /** The steers still waiting on hooks, taken back: none of them is sent now. */
  takeWaitingSteers(): string[] {
    const taken = [...this.waitingSteers];
    this.waitingSteers.clear();
    for (const steer of taken) steer.taken.abort();
    return taken.map((steer) => steer.text);
  }

  hasUnreadPrompt(): boolean {
    return this.unread || (this.session.hasUnreadPrompt?.() ?? false);
  }

  /** The event as the owner reads it: the read of a led input names the words it handed. */
  readEvent(event: SessionEvent): SessionEvent {
    if (event.type !== "input_read") return event;
    const own = this.led.get(event.textSha256);
    return own === undefined ? event : { ...event, textSha256: own.sha };
  }

  /** A text the session gives back, as the owner handed it. */
  handed(text: string): string {
    return this.led.get(sha256(text))?.text ?? text;
  }

  private remember(led: string, text: string): void {
    this.led.set(sha256(led), { text, sha: sha256(text) });
    // Every listener reads each read, so none is taken out on a read; the oldest go instead.
    for (const key of this.led.keys()) {
      if (this.led.size <= LED_KEPT) break;
      this.led.delete(key);
    }
  }

  /**
   * Delivers one input through `send` once the hooks it runs answered;
   * `stopped` when a stop, or `taken` back, came first.
   */
  async deliver<T>(
    text: string,
    hookPrompt: string | undefined,
    send: (text: string) => Promise<T>,
    taken?: AbortSignal,
  ): Promise<T | "stopped"> {
    const asks = hookPrompt !== undefined && messageRuns(this.at.hooks.runs()).length > 0;
    if (!asks && this.waiting === 0) return send(text);
    const signal = taken ? AbortSignal.any([this.stopping.signal, taken]) : this.stopping.signal;
    const ahead = this.queue;
    let release = () => {};
    this.queue = new Promise((resolve) => {
      release = resolve;
    });
    this.waiting += 1;
    try {
      await ahead;
      if (signal.aborted) return "stopped";
      const words = asks
        ? await beforeMessage(this.at, this.session, hookPrompt, signal).catch(() => [])
        : [];
      if (signal.aborted) return "stopped";
      const led = ledBy(words, text);
      if (led !== text) this.remember(led, text);
      // The next input waits only for this one to reach the session, never for its turn.
      return send(led);
    } finally {
      this.waiting -= 1;
      release();
    }
  }

  prompt = async (
    text: string,
    images?: SessionImage[],
    order?: string,
    hookPrompt?: string,
  ): Promise<void> => {
    this.unread = false;
    const sent = await this.deliver(text, hookPrompt, (led) =>
      this.session.prompt(led, images, order),
    );
    if (sent === "stopped") this.unread = true;
  };

  promptOrJoin = async (
    text: string,
    images?: SessionImage[],
    order?: string,
    hookPrompt?: string,
  ): Promise<undefined | "unread"> => {
    this.unread = false;
    const join = this.session.promptOrJoin?.bind(this.session);
    const sent = await this.deliver(text, hookPrompt, async (led) => {
      if (join) return join(led, images, order);
      await this.session.prompt(led, images, order);
      return undefined;
    });
    if (sent !== "stopped") return sent;
    this.unread = true;
    return "unread";
  };

  steer = async (
    text: string,
    images?: SessionImage[],
    order?: string,
    hookPrompt?: string,
  ): Promise<void> => {
    if (hookPrompt === undefined) return this.session.steer(text, images, order);
    const waiting = { text, taken: new AbortController() };
    this.waitingSteers.add(waiting);
    const sent = await this.deliver(
      text,
      hookPrompt,
      (led) => {
        this.waitingSteers.delete(waiting);
        return this.session.steer(led, images, order);
      },
      waiting.taken.signal,
    );
    // One the turn's end took back was accepted, as a session's own undelivered steer is.
    if (sent === "stopped" && !waiting.taken.signal.aborted) throw new StoppedBeforeHooksAnswered();
  };
}

/** The members a stop or let-go reaches: each stops the hooks still running before the session is asked. */
const STOPS = new Set<PropertyKey>([
  "abort",
  "stopSafely",
  "endTurn",
  "letGoNow",
  "detach",
  "dispose",
]);

/**
 * `session` with its message hooks (`MessageStep`). Every other member is
 * the session's own, so each reader of the session reads it as before.
 */
export function withMessageHooks(session: ModelSession, at: MessageHooksAt): ModelSession {
  const step = new MessageStep(session, at);
  const subscribe = (listener: (event: SessionEvent) => void) =>
    session.subscribe((event) => listener(step.readEvent(event)));
  return new Proxy(session, {
    get(target, key) {
      switch (key) {
        case "prompt":
          return step.prompt;
        case "promptOrJoin":
          return step.promptOrJoin;
        case "steer":
          return step.steer;
        case "takeUndeliveredSteers":
          return () => [
            ...target.takeUndeliveredSteers().map((text) => step.handed(text)),
            ...step.takeWaitingSteers(),
          ];
        case "steersInQuestion":
          return target.steersInQuestion
            ? () =>
                (target.steersInQuestion?.() ?? []).map((steer) => ({
                  ...steer,
                  text: step.handed(steer.text),
                }))
            : undefined;
        case "hasUnreadPrompt":
          return () => step.hasUnreadPrompt();
        case "subscribe":
          return subscribe;
      }
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!STOPS.has(key)) return value.bind(target);
      return (...args: unknown[]) => {
        step.stop();
        return value.apply(target, args);
      };
    },
  });
}
