import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import type { SessionImage, SessionSpec } from "../session/session";
import type { Pushed } from "./claudeSessionRecord";

/** One prompt's caller, owned by its starting or running turn. */
type Completion = { resolve: () => void; reject: (error: Error) => void };
export type Steer = { text: string; images?: SessionImage[]; order?: string };
/**
 * `withheld`: the cut is the client's mode refusing a crewmate's work
 * (`notePermissionMode`), because a Claude Code policy left it there.
 */
export type Interrupt = { at: number; cut?: string; withheld?: "policy" };
export type Starting = {
  kind: "starting";
  completion: Completion;
  early: Steer[];
  stopAsked?: Interrupt;
};
export type Running = {
  kind: "running";
  pushed: Pushed[];
  ran: boolean;
  failed: boolean;
  interrupt?: Interrupt;
} & (
  | { by: "prompt"; completion: Completion }
  | {
      by: "continuation";
      joined?: { input?: Pushed; resolve: (result: undefined | "unread") => void };
    }
);
/** A rolling session's turn; idle keeps the last inputs only for a replay acknowledgement arriving after the boundary. */
export type ClaudeTurn = { kind: "idle"; pushed: Pushed[] } | Starting | Running;

/**
 * A turn the client begins by itself, which the session's owner may refuse
 * (`SessionSpec.refuseOwnTurn`). The owner is asked once: its answer holds
 * for whatever else is said to that turn, so a steer comes back unread.
 */
export class ClaudeOwnTurn {
  private asked: { refusal: Promise<string | undefined>; refused?: true } | undefined;

  constructor(
    private readonly refuse: NonNullable<SessionSpec["refuseOwnTurn"]>,
    private readonly turn: () => ClaudeTurn,
  ) {}

  get refused(): true | undefined {
    return this.asked?.refused;
  }

  over(): void {
    this.asked = undefined;
  }

  /** The client asks before each prompt it sends its model; one of the owner's passes, checked before it was handed over. */
  readonly gate: HookCallback = async () => {
    // What it said before it asked is read first: that the last turn ended, and that this one runs.
    await new Promise((read) => setImmediate(read));
    const turn = this.turn();
    if (turn.kind === "starting" || (turn.kind === "running" && turn.by === "prompt")) return {};
    this.asked ??= { refusal: this.refuse() };
    const asked = this.asked;
    const reason = await asked.refusal;
    if (reason === undefined) return {};
    asked.refused = true;
    return { decision: "block", reason };
  };
}
