/**
 * The home sends the idle form of the detach order only to a computer that
 * lists it (`idle-let-go.md`; the approved plan of INF-7775, part A): an
 * older computer reads that order as a plain detach, which can cut the
 * client's background work, so it is never asked and keeps its client.
 *
 * A task's move to another account says so on the let-go
 * (`moved-client-jobs.md`, outside request #3600), so that computer can name
 * the move as what ended its commands.
 */
import type { LetGoReport } from "@shared/leftoverPrograms";
import type { WorkOrderChannel } from "@shared/work";
import { describe, expect, it } from "vitest";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { PlacedSession, type PlacedSessionLink } from "./placedSession";

function session(takesIdleLetGo: boolean, letGo = true, leftovers?: LetGoReport) {
  const orders: { channel: WorkOrderChannel; args: unknown }[] = [];
  const heard: LetGoReport[] = [];
  const link: PlacedSessionLink = {
    task: "t-1",
    backend: "claude",
    recordDir: "/tmp/t-1",
    callbacks: undefined,
    order: async (channel, args) => {
      orders.push({ channel, args });
      return { ok: true, letGo, ...(leftovers ? { leftovers } : {}) } as never;
    },
    inReach: () => true,
    takesIdleLetGo: () => takesIdleLetGo,
    takesFirstSteer: () => false,
    takesBackgroundCommands: () => false,
    copy: async () => {},
    interrupted: () => "",
    unheard: () => "",
    released: () => {},
    letGoLeftovers: (report) => heard.push(report),
  };
  const placed = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, {
    sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
    backend: "claude",
    controlProfile: CLAUDE_CONTROL_PROFILE,
    streaming: false,
  });
  return { placed, orders, heard };
}

describe("a waiting client held on a computer that runs work", () => {
  it("is asked to go in the idle form, and answers what the computer decided", async () => {
    const kept = session(true, false);
    expect(await kept.placed.letGoIdle()).toBe(false);
    expect(kept.orders).toEqual([
      {
        channel: "inf:session:detach",
        args: [{ orderId: expect.stringMatching(/^detach:/), task: "t-1", idle: true }],
      },
    ]);
    expect(await session(true, true).placed.letGoIdle()).toBe(true);
  });

  it("is told when it goes because its task moves, and only then", async () => {
    const moved = session(true);
    moved.placed.dispose("move");
    await moved.placed.closed();
    const closed = session(true);
    closed.placed.dispose();
    await closed.placed.closed();
    const sent = [moved, closed].map(({ orders }) => orders.map(({ args }) => args));
    expect(sent).toEqual([
      [[{ orderId: expect.stringMatching(/^detach:/), task: "t-1", moved: true }]],
      [[{ orderId: expect.stringMatching(/^detach:/), task: "t-1" }]],
    ]);
  });

  it("is never asked on a computer without the idle form", async () => {
    const older = session(false);
    expect(await older.placed.letGoIdle()).toBe(false);
    expect(older.orders).toEqual([]);
  });

  // The ask on a let-go that left 40 programs running: "make sure a finished
  // run can never leave processes behind again". The computer ends them, and
  // its report reaches the home's timeline (`noteLetGo`).
  it("hands the home what the computer's let-go ended and found still running", async () => {
    const report: LetGoReport = {
      programs: [
        { pid: 737366, name: "tail", outcome: "ended", started: "Tue Dec 15 19:27:44 2026" },
      ],
      stillRunning: [{ pid: 741002, name: "qemu-system-x86", started: "Tue Dec 15 19:40:12 2026" }],
      holders: "checked",
    };
    const there = session(true, true, report);
    expect(await there.placed.letGoIdle()).toBe(true);
    expect(there.heard).toEqual([report]);
  });
});
