import { AsyncLocalStorage } from "node:async_hooks";
import {
  atDoor,
  STAY_ACTORS,
  StayRefused,
  type StayActor,
  type StayDoorAnswer,
} from "@shared/stayDoors";
import type { StayHold, StayTaker } from "@shared/workStay";
import { KeyedTurns } from "../keyedTurns";
import type { TaskPlacement } from "./taskPlacement";

/**
 * The home's holder of each task's stay (docs/helper.md, "A stay's
 * holder"): the one place every door asks (`door`), and the queue, per task,
 * that an actor whose row says `queue` waits in behind what took the stay
 * (`enter`). The stay's state itself is the task record's
 * (`TaskPlacement.stayHold`), written by `take` and by the steps that give
 * it back or end it; each of those calls `settle`, which lets the queue go
 * once the stay is no longer ending.
 */
export class StayHolder {
  private readonly turns = new KeyedTurns();
  /** Each ending stay's release, which its queue's first slot waits on; settled by `settle`. */
  private readonly gates = new Map<string, () => void>();
  /** The task whose stay's holder runs the code under way, so its own steps pass their doors (`asHolder`). */
  private readonly holding = new AsyncLocalStorage<string>();

  constructor(private readonly placement: Pick<TaskPlacement, "stayHold" | "takeStay">) {}

  hold(taskId: string): StayHold {
    return this.placement.stayHold(taskId);
  }

  /**
   * What `actor` meets at its door for the task now (`atDoor`). What holds
   * the stay passes the doors of its own ending stay whose rows say
   * `holder`: the working copy is the move's to pack, carry and undo and the
   * close's to save, and a close a move's own steps start must not wait
   * behind that move. Any other actor its steps reach, such as an account
   * switch a listener starts, meets the door as any other caller does.
   */
  door(taskId: string, actor: StayActor): StayDoorAnswer {
    const hold = this.hold(taskId);
    const row: { holder?: true } = STAY_ACTORS[actor];
    if (hold.state === "ending" && row.holder && this.holding.getStore() === taskId)
      return { kind: "pass" };
    return atDoor(taskId, hold, actor);
  }

  /** Throws the door's refusal (`StayRefused`) unless it passes; for a row that drops. */
  pass(taskId: string, actor: StayActor): void {
    const answer = this.door(taskId, actor);
    if (answer.kind !== "pass") throw new StayRefused(answer);
  }

  /**
   * Passes the door, waiting behind what took the stay while the actor's
   * row says it queues (`KeyedTurns`, per task), and answers the door once
   * it no longer says wait: `pass`, or the refusal of a stay that ended or
   * of a row that drops.
   */
  async enter(taskId: string, actor: StayActor): Promise<StayDoorAnswer> {
    for (;;) {
      const answer = this.door(taskId, actor);
      if (answer.kind !== "wait") return answer;
      // A stay saved ending, as a restart finds one, has no slot yet: its
      // release is whichever step gives it back or ends it.
      if (!this.gates.has(taskId)) this.gate(taskId);
      await this.turns.run(taskId, async () => {});
    }
  }

  /** `taker` takes the task's stay (`TaskPlacement.takeStay`); true when it was open and is taken now. */
  take(taskId: string, taker: StayTaker): boolean {
    if (!this.placement.takeStay(taskId, taker)) return false;
    this.gate(taskId);
    return true;
  }

  /**
   * The stay's state may have changed: once it is no longer ending, every
   * actor queued behind what took it goes on, each asking its door again.
   */
  settle(taskId: string): void {
    if (this.hold(taskId).state === "ending") return;
    const release = this.gates.get(taskId);
    this.gates.delete(taskId);
    release?.();
  }

  /**
   * Runs `run` as what takes or holds the task's stay - its move, its close
   * - whose own steps pass every door of the stay it holds (`door`).
   */
  asHolder<T>(taskId: string, run: () => T): T {
    return this.holding.run(taskId, run);
  }

  private gate(taskId: string): void {
    if (this.gates.has(taskId)) return;
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gates.set(taskId, release);
    void this.turns.run(taskId, () => released);
  }
}
