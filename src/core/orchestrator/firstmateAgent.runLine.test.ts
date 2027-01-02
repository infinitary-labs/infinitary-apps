import { UNMANAGED } from "@shared/managedPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  drained,
  fakeClockEachTest,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import type { CoreDispatch } from "../dispatcher";
import { openInMemoryDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { seedTask } from "../tasks/seedTask";
import type { TaskService } from "../tasks/taskService";
import { CAPTAIN_TURN_REF } from "./firstmateAgent";
import { filedCardTask, runWorkWords } from "./runFound";
import { Scheduler } from "./scheduler";
import { SettingPressCards } from "./settingPressCards";
import { captainTurn, type TypedWake } from "./wakes";

// This file is not about the utility-QoS clamp, so what the product spawns
// runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

describe("a run's found line through the real tools", () => {
  const wired = (extra?: Parameters<typeof setup>[0]) => {
    const db = openInMemoryDatabase();
    const inbox = new InboxStore(db);
    const store = new ScheduleStore(db);
    let tasks: TaskService | undefined;
    let cards:
      | {
          get(id: string): { title?: string; taskId?: string } | undefined;
          stored(id: string): { title?: string; taskId?: string } | undefined;
        }
      | undefined;
    const scheduler = new Scheduler({
      store,
      notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
      inbox,
      broadcastEvent: () => {},
      startedBy: (id) => tasks?.capture.automationStart(id),
      workWords: (kind, id) =>
        cards && tasks ? runWorkWords(kind, id, cards, (taskId) => tasks?.get(taskId)) : undefined,
      cardTask: (id) =>
        cards && tasks
          ? filedCardTask(id, cards, (cardId) => tasks?.capture.taskForCard(cardId)?.id)
          : undefined,
    });
    const harness = setup({ ...extra, db, scheduler });
    tasks = harness.tasks;
    cards = harness.supervisor.cards;
    return { ...harness, scheduler, inbox };
  };

  const due = (scheduler: Scheduler, prompt: string, name: string) => {
    const rule = scheduler.create({ kind: "every", minutes: 60 }, prompt, true, name);
    return rule;
  };

  it("refuses a card that names no run when the turn read several", async () => {
    const { agent, session, specs, scheduler } = wired();
    const audit = due(scheduler, "Audit my sessions.", "Nightly session audit");
    const velocity = due(scheduler, "Audit development velocity.", "Nightly velocity");
    scheduler.tick(Math.max(audit.nextFire, velocity.nextFire) + 1);
    agent.pokeInbox();
    await tick();
    await expect(
      toolsOf(specs).get("emit_card")?.execute("unnamed", {
        title: "Start the session audit",
        body: "<p>Start the session audit.</p>",
      }),
    ).rejects.toThrow(/name the one this work answers with origin/);
    session.emitTurnEnd("Nothing shown.");
    session.resolveNextPrompt();
    await tick();
  });

  it("names a card filed on its own task once", async () => {
    const { agent, session, specs, scheduler } = wired();
    const rule = due(scheduler, "Audit my sessions.", "Nightly session audit");
    scheduler.tick(rule.nextFire + 1);
    agent.pokeInbox();
    await tick();
    await toolsOf(specs).get("emit_card")?.execute("audit", {
      title: "Start the session audit",
      body: "<p>Start the session audit.</p>",
    });
    session.emitTurnEnd("");
    session.resolveNextPrompt();
    await tick();
    const found = scheduler.history(rule.id)[0]?.found ?? "";
    expect(found).toContain("Start the session audit");
    expect(found.split("Start the session audit")).toHaveLength(2);
  });

  it("names a card the person closed before the turn ended by its title, not its id", async () => {
    const { agent, session, specs, scheduler, supervisor } = wired();
    const rule = due(scheduler, "Audit my sessions.", "Nightly session audit");
    scheduler.tick(rule.nextFire + 1);
    agent.pokeInbox();
    await tick();
    await toolsOf(specs).get("emit_card")?.execute("audit", {
      title: "Start the session audit",
      body: "<p>Start the session audit.</p>",
    });
    const cardId = supervisor.cards
      .snapshot()
      .find((card) => card.title === "Start the session audit")?.id;
    expect(cardId).toBeTruthy();
    supervisor.cards.close(cardId ?? "", { kind: "firstmate" });
    expect(supervisor.cards.get(cardId ?? "")).toBeUndefined();
    expect(runWorkWords("card", cardId ?? "", supervisor.cards, () => undefined)).toBe(
      "Start the session audit",
    );
    session.emitTurnEnd("");
    session.resolveNextPrompt();
    await tick();
    const run = scheduler.history(rule.id)[0];
    expect(run?.found).toContain("Start the session audit");
    expect(run?.found).not.toContain(cardId);
    expect(run?.cards).toContain(cardId);
  });

  it("keeps the card an app change shows on the run it named", async () => {
    const devices = [
      {
        id: "studio-1",
        kind: "mac" as const,
        name: "Studio",
        pairedAt: 1,
        abilities: { control: { on: true }, work: { on: true } },
      },
    ];
    const dispatch = (async (channel: string) => {
      if (channel === "inf:policy:get") return UNMANAGED as never;
      return (channel === "inf:devices:list" ? devices : { ok: true }) as never;
    }) as unknown as CoreDispatch;
    const { agent, session, specs, scheduler, supervisor } = wired({
      settingPress: (crew) => {
        const press = new SettingPressCards({
          facts: {
            devices: () => devices,
            homeName: () => "Mac mini",
            abilitiesUnreadable: () => false,
            keepsCopy: () => false,
            scheduler: { isOn: () => true, canTurn: () => true, waiting: () => 0 },
            keptJobs: () => [],
          },
          raise: (card, options) => crew.cards.hostCards.raiseHostCard(card, options),
        });
        press.bindDispatch(dispatch, () => true);
        crew.hostOps.setSettingPress(press);
        return press;
      },
    });
    const audit = due(scheduler, "Audit my sessions.", "Nightly session audit");
    const velocity = due(scheduler, "Audit development velocity.", "Nightly velocity");
    scheduler.tick(Math.max(audit.nextFire, velocity.nextFire) + 1);
    const auditRun = scheduler.history(audit.id)[0];
    agent.bindAppDispatch(dispatch);
    agent.pokeInbox();
    await tick();
    await toolsOf(specs)
      .get("app_change")
      ?.execute("ability", {
        action: "device-ability",
        value: { deviceId: "studio-1", ability: "control", on: false },
        evidence: "the captain asked",
        origin: `${audit.id}#${auditRun?.id}`,
      });
    const cardId = supervisor.cards
      .snapshot()
      .find((card) => card.title === "Stop Studio controlling your first mate?")?.id;
    expect(cardId).toBeTruthy();
    session.emitTurnEnd("Offered the setting card.");
    session.resolveNextPrompt();
    await tick();
    expect(scheduler.history(audit.id)[0]?.cards).toContain(cardId);
    expect(scheduler.history(velocity.id)[0]?.cards ?? []).not.toContain(cardId);
  });

  it("keeps an older task on the run a later update named beside a message", async () => {
    const db = openInMemoryDatabase();
    const inbox = new InboxStore(db);
    const store = new ScheduleStore(db);
    let tasks: TaskService | undefined;
    let cards:
      | {
          get(id: string): { title?: string; taskId?: string } | undefined;
          stored(id: string): { title?: string; taskId?: string } | undefined;
        }
      | undefined;
    const scheduler = new Scheduler({
      store,
      notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
      inbox,
      broadcastEvent: () => {},
      startedBy: (id) => tasks?.capture.automationStart(id),
      workWords: (kind, id) =>
        cards && tasks ? runWorkWords(kind, id, cards, (taskId) => tasks?.get(taskId)) : undefined,
      cardTask: (id) =>
        cards && tasks
          ? filedCardTask(id, cards, (cardId) => tasks?.capture.taskForCard(cardId)?.id)
          : undefined,
    });
    const rule = due(scheduler, "Audit my sessions.", "Nightly session audit");
    let runId = 0;
    const { agent, session, specs, supervisor } = setup({
      db,
      scheduler,
      beforeBoot: ({ tasks: seeded }) => {
        tasks = seeded;
        seedTask(seeded, { id: "older", title: "Audit last day's sessions", status: "idle" });
        seeded.capture.saveOrigin("older", {
          kind: "chose",
          cardId: "card-old",
          card: "Earlier",
          choice: "Go",
        });
        scheduler.tick(rule.nextFire + 1);
        runId = scheduler.history(rule.id)[0]?.id ?? 0;
        inbox.enqueue(
          FIRSTMATE_RECIPIENT,
          captainTurn("what about the review?", false),
          CAPTAIN_TURN_REF,
          "captain",
        );
      },
    });
    cards = supervisor.cards;
    agent.pokeInbox();
    await drained(session, 1);
    expect(session.prompts[0]).toContain("[user]\nwhat about the review?");
    await toolsOf(specs)
      .get("update_task")
      ?.execute("retitle", {
        task: "older",
        title: "Audit the sessions again",
        origin: `${rule.id}#${runId}`,
      });
    session.emitTurnEnd("The review is already in work.");
    session.resolveNextPrompt();
    await tick();
    const settled = scheduler.history(rule.id)[0];
    expect(settled?.tasks).toContain("older");
    expect(settled?.found).toContain("Audit the sessions again");
    expect(settled?.found).not.toContain("The review is already in work.");
  });

  it("keeps both runs on a task a second run updates and skips no-op updates", async () => {
    const { agent, session, specs, scheduler, tasks } = wired();
    const audit = due(scheduler, "Audit my sessions.", "Nightly session audit");
    const velocity = due(scheduler, "Audit development velocity.", "Nightly velocity");
    scheduler.tick(Math.max(audit.nextFire, velocity.nextFire) + 1);
    const auditRun = scheduler.history(audit.id)[0];
    const velocityRun = scheduler.history(velocity.id)[0];
    seedTask(tasks, { id: "shared", title: "Audit last day's sessions", status: "idle" });
    tasks.capture.saveOrigin("shared", {
      kind: "automation",
      ruleId: audit.id,
      run: auditRun?.id,
    });
    seedTask(tasks, { id: "untouched", title: "Leave me alone", status: "idle" });
    agent.pokeInbox();
    await tick();
    await toolsOf(specs)
      .get("update_task")
      ?.execute("retitle", {
        task: "shared",
        title: "Audit sessions and velocity",
        origin: `${velocity.id}#${velocityRun?.id}`,
      });
    await toolsOf(specs)
      .get("update_task")
      ?.execute("noop", {
        task: "untouched",
        title: "Leave me alone",
        origin: `${velocity.id}#${velocityRun?.id}`,
      });
    session.emitTurnEnd("Updated.");
    session.resolveNextPrompt();
    await tick();
    expect(scheduler.history(audit.id)[0]?.tasks).toEqual(["shared"]);
    expect(scheduler.history(velocity.id)[0]?.tasks).toEqual(["shared"]);
    expect(scheduler.history(velocity.id)[0]?.tasks).not.toContain("untouched");
  });

  it("keeps an older task on the run when save-first settle_task finishes behind the answer", async () => {
    let releaseDisk: (() => void) | undefined;
    const diskReady = new Promise<void>((resolve) => {
      releaseDisk = resolve;
    });
    let diskCalls = 0;
    const { agent, session, specs, scheduler, tasks } = wired({
      onDisk: () => (++diskCalls === 1 ? diskReady : Promise.resolve()),
    });
    const audit = due(scheduler, "Audit my sessions.", "Nightly session audit");
    const velocity = due(scheduler, "Audit development velocity.", "Nightly velocity");
    scheduler.tick(Math.max(audit.nextFire, velocity.nextFire) + 1);
    const auditRun = scheduler.history(audit.id)[0];
    seedTask(tasks, {
      id: "older",
      title: "Audit last day's sessions",
      status: "idle",
      outcome: "Audited.",
    });
    agent.pokeInbox();
    await tick();
    await toolsOf(specs)
      .get("settle_task")
      ?.execute("close-older", {
        task_id: "older",
        mode: "discard",
        confirm: true,
        closing_sentence: "Discarded the stale session audit.",
        origin: `${audit.id}#${auditRun?.id}`,
      });
    session.emitTurnEnd("Settled.");
    session.resolveNextPrompt();
    await tick();
    releaseDisk?.();
    await tick();
    expect(tasks.get("older")?.status).toBe("dropped");
    expect(scheduler.history(audit.id)[0]?.tasks).toContain("older");
    expect(scheduler.history(audit.id)[0]?.found).toContain("Audit last day's sessions");
    expect(scheduler.history(audit.id)[0]?.found).not.toContain("Settled.");
    expect(scheduler.history(velocity.id)[0]?.tasks ?? []).not.toContain("older");
  });

  it("keeps a save-first review_of start on the run that asked for it", async () => {
    let releaseDisk: (() => void) | undefined;
    const diskReady = new Promise<void>((resolve) => {
      releaseDisk = resolve;
    });
    let diskCalls = 0;
    const { agent, session, specs, scheduler, tasks, supervisor } = wired({
      onDisk: () => (++diskCalls === 1 ? diskReady : Promise.resolve()),
    });
    const audit = due(scheduler, "Audit my sessions.", "Nightly session audit");
    const velocity = due(scheduler, "Audit development velocity.", "Nightly velocity");
    scheduler.tick(Math.max(audit.nextFire, velocity.nextFire) + 1);
    const auditRun = scheduler.history(audit.id)[0];
    seedTask(tasks, { id: "builder", title: "Ship the audit fix", status: "idle" });
    vi.spyOn(supervisor.intake, "commission").mockImplementation(async (input) => {
      seedTask(tasks, { id: "rev1", title: "Review the audit fix", status: "running" });
      if (input.origin) tasks.capture.saveOrigin("rev1", input.origin);
      return { taskId: "rev1", crewmate: "crewmate" };
    });
    agent.pokeInbox();
    await tick();
    await toolsOf(specs)
      .get("spawn_crewmate")
      ?.execute("start-review", {
        title: "Review the audit fix",
        short_title: "Review audit fix",
        goal: "Review the audit fix.",
        shape: { review_of: "builder" },
        origin: `${audit.id}#${auditRun?.id}`,
      });
    session.emitTurnEnd("Started review.");
    session.resolveNextPrompt();
    await tick();
    releaseDisk?.();
    await tick();
    expect(scheduler.history(audit.id)[0]?.tasks).toContain("rev1");
    expect(scheduler.history(audit.id)[0]?.found).toContain("Review the audit fix");
    expect(scheduler.history(audit.id)[0]?.found).not.toContain("Started review.");
    expect(scheduler.history(velocity.id)[0]?.tasks ?? []).not.toContain("rev1");
  });

  it("does not rewrite a handled run when a later turn answers its task's report", async () => {
    const { agent, session, specs, scheduler, tasks, inbox } = wired();
    const audit = due(scheduler, "Audit my sessions.", "Nightly session audit");
    const velocity = due(scheduler, "Audit development velocity.", "Nightly velocity");
    scheduler.tick(Math.max(audit.nextFire, velocity.nextFire) + 1);
    const auditRun = scheduler.history(audit.id)[0];
    seedTask(tasks, { id: "reporter", title: "Audit last day's sessions", status: "idle" });
    tasks.capture.saveOrigin("reporter", {
      kind: "automation",
      ruleId: audit.id,
      run: auditRun?.id,
    });
    seedTask(tasks, { id: "followup", title: "Follow up on audit", status: "idle" });
    agent.pokeInbox();
    await tick();
    await toolsOf(specs)
      .get("update_task")
      ?.execute("first-turn", {
        task: "reporter",
        title: "Audit last day's sessions now",
        origin: `${audit.id}#${auditRun?.id}`,
      });
    session.emitTurnEnd("First turn done.");
    session.resolveNextPrompt();
    await tick();
    const before = scheduler.history(audit.id)[0];
    expect(before?.tasks).toEqual(["reporter"]);
    expect(before?.found).toContain("Audit last day's sessions now");

    const report = {
      facts: {
        kind: "report",
        task: { id: "reporter", title: "Audit last day's sessions now" },
        crewmate: "crewmate",
        excerpt: "Found one follow-up.",
        filed: [],
        cards: [],
      },
    } as unknown as TypedWake;
    inbox.enqueueWake(FIRSTMATE_RECIPIENT, report, "crewmate-report", "reporter");
    agent.pokeInbox();
    await drained(session, 2);
    await toolsOf(specs).get("update_task")?.execute("later-turn", {
      task: "followup",
      title: "Follow up on audit from report",
    });
    session.emitTurnEnd("Later turn done.");
    session.resolveNextPrompt();
    await tick();
    const after = scheduler.history(audit.id)[0];
    expect(after?.tasks).toEqual(["reporter"]);
    expect(after?.found).toBe(before?.found);
  });
});
