/**
 * What a crewmate's conversation holds of its standing directions
 * (`crewDirections.ts`), at the one rule no turn test reaches cheaply: a
 * conversation whose folds the host cannot hear - one held on a computer
 * that does not list `conversation-folds` - is served the set on every turn.
 * INF-2599, the captain: "Send a crewmate its directions once, and again
 * only when they change"; a fold the home never hears would otherwise leave
 * that crewmate without them.
 */

import { describe, expect, it } from "vitest";
import { renderDirections } from "../knowledge/directions";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { CrewCore } from "./crewCore";
import {
  handedDirections,
  handedRules,
  heardDirections,
  ruleDigests,
  servesDirections,
} from "./crewDirections";
import type { TaskRuntime } from "./crewRuntime";
import { directionsFor } from "./promptContext";

const ROWS = [
  {
    id: "review-once",
    kind: "direction" as const,
    text: "Do not re-review a task only because main moved.",
    scope: "repo-meter",
    scopeName: "meter",
    origin: "captain-turn" as const,
    authority: "instruction" as const,
    revision: 1,
    updatedAt: 1_762_400_000_000,
  },
];

const BLOCK = renderDirections(ROWS) ?? "";

describe("a crewmate conversation's standing directions", () => {
  it("serves a conversation whose folds go unheard on every turn, and holds a read one whose folds are heard", () => {
    const served = `Count the long presses too.\n\n${BLOCK}`;
    const read = heardDirections(handedDirections("conversation-1", BLOCK, served), {
      type: "request_started",
    });
    expect(read?.read).toBe(true);
    expect(servesDirections(read, "conversation-1", BLOCK, false)).toBe(true);
    expect(servesDirections(read, "conversation-1", BLOCK, true)).toBe(false);
  });

  it("serves a conversation whose folds go unheard the whole set, never only a change", () => {
    const held = heardDirections(
      handedRules(
        undefined,
        "conversation-1",
        {
          block: "",
          whole: "an earlier set",
          rules: ruleDigests([["old-rule", "an earlier line"]]),
        },
        "an earlier input",
      ),
      { type: "request_started" },
    );
    const core = {
      options: {
        tasks: { get: () => undefined },
        knowledge: { directions: { standing: () => ROWS } },
      },
      facts: { foldsHeard: () => false },
    } as unknown as CrewCore;
    const session = { sessionId: "conversation-1", controlProfile: PI_CONTROL_PROFILE };
    const task = { directions: held, session };

    const served = directionsFor(core, "task-1", task as unknown as TaskRuntime);

    expect(served?.block).toBe(BLOCK);
  });

  // The default branch's short builder text: its directions name the radar guide, which its
  // shorter prompt leaves out, so sending rows one by one must not drop that from the whole copy.
  it("names a short-text builder's radar guide in the whole copy", () => {
    const core = {
      options: {
        tasks: { get: () => undefined },
        knowledge: { directions: { standing: () => ROWS } },
      },
      facts: { foldsHeard: () => true },
    } as unknown as CrewCore;
    const session = { sessionId: "conversation-1", controlProfile: PI_CONTROL_PROFILE };
    const task = { builderText: { radar: true }, session };

    const served = directionsFor(core, "task-1", task as unknown as TaskRuntime);

    expect(served?.block).toContain(BLOCK);
    expect(served?.block).toContain("`infinitary-task-axi guide risk-radar`");
  });
});
