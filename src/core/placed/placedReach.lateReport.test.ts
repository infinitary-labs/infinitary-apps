import { describe, expect, it, vi } from "vitest";
import {
  api,
  gate,
  model,
  placedWorldHooks,
  stops,
  world,
} from "../../../tests/helpers/placedWorld";
import {
  scriptedClaudeCleanup,
  scriptedClaudeWorld,
} from "../../../tests/helpers/scriptedClaudeContract";
import { UNHEARD_END_NOTE } from "../orchestrator/crewTurns";
import { QUIET_CARD_MS } from "../orchestrator/crewWatch";

/**
 * Upstream issue #1852: a report (a crewmate's `report` command) that reaches
 * the home after its turn ended there opens a turn on a computer that runs
 * work. These cases hold how that turn ends: at once for Claude with no
 * background task, on the computer's own answer, on an interrupt, and at the
 * twenty-minute check; and what an interrupt says while the computer is out
 * of reach. The other placed cases are in `placedReach.test.ts`.
 */

// Integration budget as placedReach.test.ts: real git on both sides.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** The home's one clock: the wall clock, moved on when a case waits out a backoff. */
let ahead = 0;
const now = () => Date.now() + ahead;
placedWorldHooks({
  now,
  reset: () => {
    ahead = 0;
  },
});

describe("a task that runs on a computer that runs work, its late report", () => {
  // Upstream issue #1852: a crewmate's report command went on as a
  // background job and reached the home after its turn had ended there. The
  // task showed running for hours, and no interrupt ended it.
  it("ends the turn a late report opens at once on another computer, counting the report once (#1852)", async () => {
    const at = await world();
    model([
      { tools: [{ name: "report", args: { text: "Merge request open." } }] },
      { text: "Done." },
      { text: "Read your follow-up." },
    ]);
    await at.start("t-late-now");
    const home = at.home();
    await expect.poll(() => home.tasks.get("t-late-now")?.outcome).toBe("Merge request open.");
    await expect.poll(() => home.tasks.get("t-late-now")?.activity).toBe("idle");
    await home.placed.answer(at.deviceId, "inf:work:report", {
      task: "t-late-now",
      callId: "report-now",
      text: "The check finished too.",
    });

    await expect.poll(() => home.tasks.get("t-late-now")?.outcome).toBe("The check finished too.");
    expect(home.tasks.get("t-late-now")?.activity).toBe("idle");
    const reports = home.tasks
      .timeline("t-late-now")
      .filter((event) => event.kind === "report" && event.text === "The check finished too.");
    expect(reports).toHaveLength(1);
    // The next message goes as its own turn, with no interrupt needed.
    await home.supervisor.steer.steerCrewmate("t-late-now", "Now check the header.");
    await expect.poll(() => home.tasks.get("t-late-now")?.outcome).toBe("Read your follow-up.");
    expect(home.tasks.get("t-late-now")?.activity).toBe("idle");
  });

  it("ends the turn a late report opens at once on another computer for a Claude crewmate with no background task (#1852)", async () => {
    const claude = await scriptedClaudeWorld();
    stops.push(scriptedClaudeCleanup);
    const at = await world(undefined, { claude });
    const home = at.home();
    const taskId = "t-late-claude";
    try {
      claude.answer({ text: "Merge request open." });
      await at.start(taskId);
      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("Merge request open.");
      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      await home.placed.answer(at.deviceId, "inf:work:report", {
        task: taskId,
        callId: "report-claude-now",
        text: "The check finished too.",
      });

      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("The check finished too.");
      expect(home.tasks.get(taskId)?.activity).toBe("idle");
      const reports = home.tasks
        .timeline(taskId)
        .filter((event) => event.kind === "report" && event.text === "The check finished too.");
      expect(reports).toHaveLength(1);
      // The next message goes as its own turn, with no interrupt needed.
      const asked = claude.served().length;
      claude.answer({ text: "Read your follow-up." });
      await home.supervisor.steer.steerCrewmate(taskId, "Now check the header.");
      await expect.poll(() => claude.served().length).toBeGreaterThan(asked);
      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("Read your follow-up.");
      expect(home.tasks.get(taskId)?.activity).toBe("idle");
    } finally {
      claude.endClient();
    }
  });

  it("keeps the turn a late report opens on another computer open while a Claude crewmate's client runs background work (#1852)", async () => {
    const claude = await scriptedClaudeWorld();
    stops.push(scriptedClaudeCleanup);
    const at = await world(undefined, { claude });
    const home = at.home();
    const taskId = "t-late-claude-bg";
    const posture = () => {
      const record = home.tasks.get(taskId);
      if (!record) throw new Error(`No task ${taskId}.`);
      return home.supervisor.postures.workPosture(record);
    };
    try {
      claude.answer({ text: "Merge request open." });
      await at.start(taskId);
      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("Merge request open.");
      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      claude.listBackgroundTasks([{ id: "bybac1mss", description: "Run the long suite" }]);
      await expect.poll(posture).toEqual({ state: "active", reason: "job" });

      await home.placed.answer(at.deviceId, "inf:work:report", {
        task: taskId,
        callId: "report-claude-bg",
        text: "The check finished too.",
      });
      // The turn stays open while the client runs its background task.
      expect(home.tasks.get(taskId)?.activity).toBe("running");
      // The client begins the turn it knows of by itself, and its end ends it here.
      claude.answer({ text: "The suite passed." });
      claude.continueTurn();
      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      expect(home.tasks.get(taskId)?.outcome).toBe("The check finished too.");
      const reports = home.tasks
        .timeline(taskId)
        .filter((event) => event.kind === "report" && event.text === "The check finished too.");
      expect(reports).toHaveLength(1);
    } finally {
      claude.endClient();
    }
  });

  it("ends the turn a late report opened when it is interrupted, and sends the words waiting on it", async () => {
    // Claude with a background task is the one turn that stays open, so the
    // interrupt is what ends it; a Pi turn ends at once and needs none.
    const claude = await scriptedClaudeWorld();
    stops.push(scriptedClaudeCleanup);
    const at = await world(undefined, { claude });
    const home = at.home();
    const taskId = "t-late";
    const posture = () => {
      const record = home.tasks.get(taskId);
      if (!record) throw new Error(`No task ${taskId}.`);
      return home.supervisor.postures.workPosture(record);
    };
    try {
      claude.answer({ text: "Merge request open." });
      await at.start(taskId);
      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("Merge request open.");
      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      claude.listBackgroundTasks([{ id: "bybac1mss", description: "Run the long suite" }]);
      await expect.poll(posture).toEqual({ state: "active", reason: "job" });

      await home.placed.answer(at.deviceId, "inf:work:report", {
        task: taskId,
        callId: "report-late",
        text: "The check finished too.",
      });
      expect(home.tasks.get(taskId)?.activity).toBe("running");
      claude.answer({ text: "Read your follow-up." });
      await home.supervisor.steer.steerCrewmate(taskId, "Now check the header.");
      await home.supervisor.sessions.interruptCrewmate(taskId, "interrupt");

      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("Read your follow-up.");
      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      expect(claude.served().at(-1)?.said).toContain("Now check the header.");
      expect(home.tasks.timeline(taskId).map((event) => event.text)).not.toContain(
        UNHEARD_END_NOTE,
      );
    } finally {
      claude.endClient();
    }
  });

  it("ends the turn a late report opened at the twenty-minute check, counting the report once (#1852)", async () => {
    // Claude with a background task, the only turn still open at the check.
    const claude = await scriptedClaudeWorld();
    stops.push(scriptedClaudeCleanup);
    const at = await world(undefined, { claude });
    const home = at.home();
    const taskId = "t-quiet";
    const posture = () => {
      const record = home.tasks.get(taskId);
      if (!record) throw new Error(`No task ${taskId}.`);
      return home.supervisor.postures.workPosture(record);
    };
    try {
      claude.answer({ text: "Merge request open." });
      await at.start(taskId);
      await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe("Merge request open.");
      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      claude.listBackgroundTasks([{ id: "bybac1mss", description: "Run the long suite" }]);
      await expect.poll(posture).toEqual({ state: "active", reason: "job" });
      await home.placed.answer(at.deviceId, "inf:work:report", {
        task: taskId,
        callId: "report-quiet",
        text: "The check finished too.",
      });
      expect(home.tasks.get(taskId)?.activity).toBe("running");

      home.supervisor.watch.checkQuietTasks(now() + QUIET_CARD_MS);

      await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
      const reports = home.tasks
        .timeline(taskId)
        .filter((event) => event.kind === "report" && event.text === "The check finished too.");
      expect(reports).toHaveLength(1);
    } finally {
      claude.endClient();
    }
  });

  it("ends the turn a refused late report opens at once, on another computer (#1852)", async () => {
    const at = await world();
    model([
      { tools: [{ name: "report", args: { text: "Merge request open." } }] },
      { text: "Done." },
    ]);
    await at.start("t-refused");
    const home = at.home();
    await expect.poll(() => home.tasks.get("t-refused")?.outcome).toBe("Merge request open.");
    await expect.poll(() => home.tasks.get("t-refused")?.activity).toBe("idle");
    await expect(
      home.placed.answer(at.deviceId, "inf:work:report", {
        task: "t-refused",
        callId: "report-refused",
        text: "Halfway.",
      }),
    ).rejects.toThrow("Report refused");

    await expect.poll(() => home.tasks.get("t-refused")?.activity, { timeout: 2000 }).toBe("idle");
  });

  it("leaves a turn still working there running when a report comes in (#1852)", async () => {
    const at = await world();
    const slow = gate();
    stops.push(() => slow.open());
    model([{ held: slow.held, text: "The suite passed." }]);
    await at.start("t-busy");
    await expect.poll(() => api.openRequests()).toBe(1);
    const home = at.home();
    await home.placed.answer(at.deviceId, "inf:work:report", {
      task: "t-busy",
      callId: "report-busy",
      text: "Halfway through the suite.",
    });

    expect(await home.placed.confirm("t-busy")).toBe(false);
    expect(home.tasks.get("t-busy")?.activity).toBe("running");
    slow.open();
    await expect.poll(() => home.tasks.get("t-busy")?.activity).toBe("idle");
  });

  // Upstream issue #1852: an interrupt answers why the task still shows running when it
  // cannot reach the computer that runs the turn.
  it("says which computer an interrupt waits for while it is out of reach, and ends the turn once it is back", async () => {
    const at = await world();
    const slow = gate();
    stops.push(() => slow.open());
    model([{ held: slow.held, text: "Never read." }]);
    await at.start("t-wait");
    await expect.poll(() => api.openRequests()).toBe(1);
    const home = at.home();
    const computer = at
      .pairing()
      .list()
      .find((device) => device.id === at.deviceId)?.name;
    await home.drop();
    await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);

    const answer = await home.supervisor.sessions.interruptCrewmate("t-wait", "interrupt");

    expect(answer).toEqual({ stillRunningOn: computer });
    expect(home.tasks.get("t-wait")?.activity).toBe("running");
    await home.listen();
    await expect.poll(() => home.tasks.get("t-wait")?.activity).toBe("idle");
  });

  it("does not give a spent late report to the next turn after a home restart (#1852)", async () => {
    const at = await world();
    model([
      { tools: [{ name: "report", args: { text: "Merge request open." } }] },
      { text: "Done." },
      { text: "Checked it again." },
    ]);
    await at.start("t-spent");
    await expect.poll(() => at.home().tasks.get("t-spent")?.outcome).toBe("Merge request open.");
    await expect.poll(() => at.home().tasks.get("t-spent")?.activity).toBe("idle");
    await at.home().placed.answer(at.deviceId, "inf:work:report", {
      task: "t-spent",
      callId: "report-spent",
      text: "The check finished too.",
    });
    await at.home().supervisor.sessions.interruptCrewmate("t-spent", "interrupt");
    await expect.poll(() => at.home().tasks.get("t-spent")?.activity).toBe("idle");

    await at.restartHome();
    await expect
      .poll(() => at.home().placed.ready(at.deviceId, "t-spent"), { timeout: 2000 })
      .toBe(true);
    // A message opens the conversation again, which is when kept reports replay.
    await at.home().supervisor.steer.steerCrewmate("t-spent", "Check once more.");
    await expect
      .poll(() => at.home().tasks.get("t-spent")?.outcome, { timeout: 2000 })
      .toBe("Checked it again.");

    const saved = at
      .home()
      .tasks.timeline("t-spent")
      .filter((event) => event.kind === "note" && event.text.includes("The check finished too."));
    expect(saved).toHaveLength(1);
  });
});
