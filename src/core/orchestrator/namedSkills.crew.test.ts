import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
  workComputer,
} from "../../../tests/helpers/crewHarness";
import { GUARD, PRIVACY, plannerWithPlanCard } from "../../../tests/helpers/planCards";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asTheCommand, asTheVoice } from "../askedFromTheCommand";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { bindTool } from "../session/tools";
import { seedTask } from "../tasks/seedTask";
import type { CrewmateSpec } from "./crewSession";
import { parseSpawnIntent } from "./intentBrief";
import { conversationRestartWake } from "./turnWakes";
import { renderWake } from "./wakes";

// Intent: issue 1387. A crewmate runs a skill kept for the user alone when
// the captain names it: a Crewmate tab line `/deploy staging` or
// `$deploy $release-notes` carries each SKILL.md whole into the crewmate's
// next turn, a task started from their typed `/deploy` carries it in its
// first prompt (and its retry too, never a review of it), a rebuilt
// conversation is served those skills again, and the person's own skills
// count while Global instructions and skills is on.

fakeCrewTimersEachTest();

// User-only skills as Claude Code's skills documentation writes them.
const DEPLOY = `---
name: deploy
description: Deploy the application to production
disable-model-invocation: true
---

Deploy $ARGUMENTS to production:

1. Run the test suite
2. Build the application
3. Push to the deployment target
`;
const RELEASE_NOTES = `---
name: release-notes
description: Write the release note for the current branch
disable-model-invocation: true
---

Read the branch's commits and write one release note in release-notes/changes/.
`;

// A user-only skill in the person's own skill folder.
const SHIP_NOTES = `---
name: ship-notes
description: Write the notes for a release
disable-model-invocation: true
---

Write the notes for release $ARGUMENTS.
`;

const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HJ3AAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=";

/** A harness whose task working copies hold the deploy and release-notes skills. */
function withSkills() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  giveSkills(h);
  return { crewmate, h };
}

/** Puts the deploy and release-notes skills in every working copy `h` makes from now on. */
function giveSkills(h: ReturnType<typeof setup>) {
  const created = vi.mocked(h.workspace.createTaskWorktree);
  const make = created.getMockImplementation();
  if (!make) throw new Error("The harness's working copy stand-in has no implementation.");
  created.mockImplementation(async (...args) => {
    const worktree = await make(...args);
    for (const [name, text] of [
      ["deploy", DEPLOY],
      ["release-notes", RELEASE_NOTES],
    ] as const) {
      const dir = join(worktree.cwd, ".claude", "skills", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), text);
    }
    return worktree;
  });
}

/** Everything the crewmate was handed: its prompts and its steers. */
function served(crewmate: ReturnType<typeof fakeCrewmate>): string {
  return [
    ...crewmate.promptCalls,
    ...crewmate.steer.mock.calls.map((call) => String(call[0])),
  ].join("\n");
}

describe("skills the captain names reach the crewmate (issue 1387)", () => {
  it("serves a /name Crewmate tab line's skill with its arguments", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    expect(served(crewmate)).not.toContain("<named_skill");
    expect(await h.supervisor.steer.steerFromCrewmateTab(taskId, "/deploy staging")).toEqual({
      ok: true,
    });
    await vi.waitFor(() => expect(served(crewmate)).toContain('<named_skill name="deploy"'));
    expect(served(crewmate)).toContain("Deploy staging to production:");
    await h.supervisor.sessions.interruptCrewmate(taskId, "cancel");
    await tick();
  });

  it("serves every $name of a Crewmate tab line, and says which it could not", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "$deploy $release-notes $lint");
    await vi.waitFor(() => expect(served(crewmate)).toContain('<named_skill name="release-notes"'));
    expect(served(crewmate)).toContain('<named_skill name="deploy"');
    expect(served(crewmate)).toContain(
      "The captain also named the skill lint, which is not served",
    );
    await h.supervisor.sessions.interruptCrewmate(taskId, "cancel");
    await tick();
  });

  it("serves the skills a task's ask kept in its first prompt", async () => {
    const { crewmate, h } = withSkills();
    await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: {
        ...intentOf("/deploy staging"),
        skills: [{ name: "deploy", arguments: "staging" }],
      },
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    expect(crewmate.promptCalls[0]).toContain('<named_skill name="deploy"');
    expect(crewmate.promptCalls[0]).toContain("Deploy staging to production:");
  });

  it("serves a Crewmate tab line that carries a picture through the lane", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await endTurn(crewmate, taskId, "Ready.");
    expect(
      await h.supervisor.steer.steerFromCrewmateTab(taskId, "/deploy staging", {
        images: [{ mimeType: "image/png", data: ONE_PIXEL_PNG }],
      }),
    ).toEqual({ ok: true });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2));
    expect(crewmate.promptCalls[1]).toContain('<named_skill name="deploy"');
    expect(crewmate.promptCalls[1]).toContain("Deploy staging to production:");
  });

  it("serves a rebuilt conversation the skills the Crewmate tab named, with their latest arguments", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "/deploy staging");
    await vi.waitFor(() => expect(served(crewmate)).toContain("Deploy staging to production:"));
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "/deploy production and $lint");
    await vi.waitFor(() =>
      expect(served(crewmate)).toContain("Deploy production and $lint to production:"),
    );
    // Naming a skill in the tab leaves the task's intent as it was.
    expect(h.tasks.get(taskId)?.intent?.skills).toBeUndefined();
    // The turn a replacing conversation opens on serves its restart row as
    // every turn is composed (`CrewSessions.withStandingNow`).
    const restart = conversationRestartWake({
      restart: { from: "earlier-conversation", changed: "context" },
      taskKey: "INF-1",
    });
    const restartText = () => {
      const [row] = h.supervisor.sessions.withStandingNow(taskId, [restart]);
      return row ? renderWake(row) : "";
    };
    await vi.waitFor(() =>
      expect(restartText()).toContain("Deploy production and $lint to production:"),
    );
    const text = restartText();
    expect(text).toContain(
      "named these skills in the Crewmate tab or a card reply earlier in this task",
    );
    expect(text).toContain("Do not redo what your task's record shows done");
    expect(text.match(/<named_skill name="deploy"/g)).toHaveLength(1);
    expect(text).not.toContain("Deploy staging");
    // lint matched no skill and was reported on its own line; a restart does not repeat it.
    expect(text).not.toContain("lint, which is not served");
    // After the app restarts, the conversation that opens holds none of those
    // reads and reads the skills again from the task's record as it opens.
    h.supervisor.disposeAll();
    const next = reboot(h, async () => fakeCrewmate(), { tasks: h.tasks, inbox: h.inbox });
    next.setFirstmateHooks({ notifyOp: () => {}, retryConverse: () => {} });
    await next.sessions.resumeTask(taskId, "lane-resume");
    const [reopened] = next.sessions.withStandingNow(taskId, [restart]);
    const reopenedText = reopened ? renderWake(reopened) : "";
    expect(reopenedText).toContain("Deploy production and $lint to production:");
    expect(reopenedText).not.toContain("Deploy staging");
    await next.sessions.interruptCrewmate(taskId, "cancel");
    await tick();
    next.disposeAll();
  });

  // A line sent while the task has no open conversation, such as the first
  // after the app restarts, is read when the conversation it opens opens.
  it("serves a /name Crewmate tab line sent while the task's conversation is closed", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await endTurn(crewmate, taskId, "Ready.");
    h.supervisor.disposeAll();
    const reopened = fakeCrewmate();
    const next = reboot(h, async () => reopened, { tasks: h.tasks, inbox: h.inbox });
    next.setFirstmateHooks({ notifyOp: () => {}, retryConverse: () => {} });
    expect(await next.steer.steerFromCrewmateTab(taskId, "/deploy staging")).toEqual({
      ok: true,
    });
    await vi.waitFor(() =>
      expect(reopened.promptCalls.join("\n")).toContain('<named_skill name="deploy"'),
    );
    expect(reopened.promptCalls.join("\n")).toContain("Deploy staging to production:");
    await next.sessions.interruptCrewmate(taskId, "cancel");
    await tick();
    next.disposeAll();
  });

  it("starts a review from the merge card without the skills the build's ask named", async () => {
    const { crewmate, h } = withSkills();
    const builder = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: {
        ...intentOf("/deploy staging"),
        skills: [{ name: "deploy", arguments: "staging" }],
      },
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await endTurn(crewmate, builder.taskId, "Done.");
    vi.mocked(h.workspace.branchHead).mockResolvedValue("a".repeat(40));
    await h.supervisor.cardActions.merges.reviewFromCard(
      { id: "merge-ship", taskId: builder.taskId, title: "Ship the release" } as Card,
      builder.taskId,
      "Review carefully",
    );
    const review = h.tasks.list().find((task) => task.title === "Review: Ship the release");
    expect(review?.intent?.userWords).toBe("/deploy staging");
    expect(review?.intent?.skills).toBeUndefined();
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2));
    expect(crewmate.promptCalls[1]).not.toContain("<named_skill");
  });

  it("keeps the skills of the ask a stronger-model retry replaces", async () => {
    const { h } = withSkills();
    const previous = seedTask(h.tasks, {
      id: "attempt1",
      title: "Ship the release",
      status: "idle",
      difficulty: "medium",
      intent: {
        goal: "Ship the release",
        userWords: "/deploy staging",
        skills: [{ name: "deploy", arguments: "staging" }],
      },
    });
    const fresh = await h.supervisor.intake.commission({
      title: "Ship the release again",
      intent: parseSpawnIntent({ goal: "Ship the release" }),
      shape: { escalate_from: previous.key },
      startAfter: { at: Date.UTC(2031, 0, 2) },
    });
    expect(h.tasks.get(fresh.taskId)?.intent?.skills).toEqual([
      { name: "deploy", arguments: "staging" },
    ]);
  });

  it("serves a user-only skill of the person's own only while Global instructions and skills is on", async () => {
    const home = scratchDir("named-skills-home-");
    const dir = join(home, ".claude", "skills", "ship-notes");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), SHIP_NOTES);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    try {
      for (const enabled of [true, false]) {
        const crewmate = fakeCrewmate();
        const h = setup(crewmate, {
          personal: {
            enabled: () => enabled,
            version: () => ({ version: "a".repeat(64), since: 1_000, files: 1 }),
          },
        });
        const { taskId } = await h.supervisor.intake.commission({
          title: "Ship the release",
          intent: intentOf("Ship the release"),
        });
        await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
        await h.supervisor.steer.steerFromCrewmateTab(taskId, "/ship-notes 2.4");
        await vi.waitFor(() => expect(served(crewmate)).toContain("ship-notes"));
        if (enabled) {
          expect(served(crewmate)).toContain(
            `<named_skill name="ship-notes" folder=${JSON.stringify(dir)}>`,
          );
          expect(served(crewmate)).toContain("Write the notes for release 2.4.");
        } else {
          expect(served(crewmate)).not.toContain("<named_skill");
          expect(served(crewmate)).toContain(
            "The captain also named the skill ship-notes, which is not served",
          );
        }
        await h.supervisor.sessions.interruptCrewmate(taskId, "cancel");
        await tick();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Words sent through the person's own command, which a script or an agent may run, name no
  // skill, on the line or on a later restart.
  it("serves nothing for a Crewmate tab line sent through the person's own command", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    expect(
      await asTheCommand(() => h.supervisor.steer.steerFromCrewmateTab(taskId, "/deploy staging")),
    ).toEqual({ ok: true });
    await vi.waitFor(() => expect(served(crewmate)).toContain("/deploy staging"));
    expect(served(crewmate)).not.toContain("<named_skill");
    expect(served(crewmate)).not.toContain("which is not served");
    const restart = conversationRestartWake({
      restart: { from: "earlier-conversation", changed: "context" },
      taskKey: "INF-1",
    });
    await vi.waitFor(() =>
      expect(h.tasks.timeline(taskId).some((event) => event.kind === "steered")).toBe(true),
    );
    const [row] = h.supervisor.sessions.withStandingNow(taskId, [restart]);
    expect(row ? renderWake(row) : "").not.toContain("<named_skill");
    await h.supervisor.sessions.interruptCrewmate(taskId, "cancel");
    await tick();
  });

  // The plan's parts name no skills of their own, so every part carries every skill the plan's
  // ask named, told it was named for the whole plan; the task that writes the plan is told to
  // plan for the skills, not to run them.
  it("gives every part filed from an approved plan the skills the plan's ask named", async () => {
    const skills = [{ name: "deploy", arguments: "staging" }];
    const h = await plannerWithPlanCard(
      { parts: [PRIVACY, GUARD], required_actions: [] },
      (h) => {
        giveSkills(h);
        return undefined;
      },
      undefined,
      { skills },
    );
    const plannerBrief = h.crewmate.promptCalls[0] ?? "";
    expect(plannerBrief).toContain("Deploy staging to production:");
    expect(plannerBrief).toContain(
      "where you plan the work, plan for these skills, naming the part that follows each, rather than running them",
    );
    expect(plannerBrief).not.toContain("Follow each as their words ask");
    h.supervisor.cardActions.act(h.plan.id, "approve", "chrome", { answers: [] });
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    for (const title of [PRIVACY.title, GUARD.title])
      expect(h.tasks.list().find((row) => row.title === title)?.intent?.skills).toEqual(skills);
    // Each part that starts reads them into its brief, under words for a part.
    const startedParts = () =>
      h.tasks.list().filter((row) => row.parentId === h.taskId && row.status === "active");
    const briefs = () =>
      // The first prompt is the planner's own brief.
      h.crewmate.promptCalls.slice(1).filter((text) => text.includes("<named_skill"));
    await vi.waitFor(() => {
      expect(startedParts().length).toBeGreaterThan(0);
      expect(briefs()).toHaveLength(startedParts().length);
    });
    for (const brief of briefs()) {
      expect(brief).toContain("Deploy staging to production:");
      expect(brief).toContain("for the whole plan this task is one part of");
      expect(brief).toContain("Follow a skill only where your own goal calls for it");
      expect(brief).not.toContain("Follow each as their words ask");
    }
    for (const part of startedParts())
      await h.supervisor.sessions.interruptCrewmate(part.id, "cancel");
    await tick();
  });
  // The app reads named skills only on the first mate's computer, so a task
  // on another computer is told they are not served there. Its working copy
  // is on this disk, so reading it here anyway would serve deploy.
  it("tells a task on another computer that its named skills are not served there", async () => {
    const crewmate = fakeCrewmate();
    const work = scratchDir("infinitary-mini-work-");
    const skill = join(work, ".claude", "skills", "deploy");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), DEPLOY);
    const h = setup(crewmate, {
      machines: workComputer("mini-device", "Studio Mac mini", {
        takesRepoless: () => true,
        signInWait: () => undefined,
        signInsOf: async () => undefined,
        cutOffOf: () => undefined,
        servingAccount: () => undefined,
        folders: () => ({
          work,
          sessions: join(work, "sessions"),
          evidence: join(work, "evidence"),
          temp: join(work, "temp"),
        }),
        prepare: async () => ({ cwd: work }),
        factories: () => ({
          pi: { backend: "pi", controlProfile: PI_CONTROL_PROFILE, open: async () => crewmate },
        }),
        install: async () => ({ outcome: "skipped" }),
      }),
    });
    vi.mocked(h.sessions.open).mockRejectedValueOnce(new Error("Claude is not signed in here."));
    const { taskId, started } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: {
        ...intentOf("/deploy staging"),
        skills: [{ name: "deploy", arguments: "staging" }],
      },
    });
    await started;
    h.tasks.placement.setDevice(taskId, "mini-device");
    await h.supervisor.starts.startQueuedNow(taskId);
    await vi.waitFor(() => expect(crewmate.promptCalls).not.toHaveLength(0));
    expect(crewmate.promptCalls[0]).toContain(
      "The captain also named the skill deploy, which is not served: your task runs on another computer",
    );
    expect(crewmate.promptCalls[0]).not.toContain("<named_skill");
  });

  // A reply under a crewmate's card is the captain's typed words too, so it
  // names skills as a Crewmate tab line does, and a restart serves them again.
  // A reply a call's voice gives holds the voice model's words, so it names none.
  it("serves the skills a reply under the crewmate's card names, but none sent through the command or a call's voice", async () => {
    const { crewmate, h } = withSkills();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the release",
      intent: intentOf("Ship the release"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec).run({
      id: "ship-where",
      title: "Where should the release go?",
      body: "<p>Staging or production.</p>",
      asking: true,
    });
    const card = h.supervisor.cards.snapshot().find((each) => each.taskId === taskId) as Card;
    h.supervisor.cardActions.replyToCard(card.id, "/deploy staging");
    await vi.waitFor(() => expect(served(crewmate)).toContain("Deploy staging to production:"));
    // deploy is read now, so only the command's mark keeps its reply from serving it again.
    await asTheCommand(async () => h.supervisor.cardActions.replyToCard(card.id, "/deploy prod"));
    await vi.waitFor(() => expect(served(crewmate)).toContain("/deploy prod"));
    expect(served(crewmate)).not.toContain("Deploy prod to production:");
    await asTheVoice(async () => h.supervisor.cardActions.replyToCard(card.id, "/deploy tonight"));
    await vi.waitFor(() => expect(served(crewmate)).toContain("/deploy tonight"));
    expect(served(crewmate)).not.toContain("Deploy tonight to production:");
    const restart = conversationRestartWake({
      restart: { from: "earlier-conversation", changed: "context" },
      taskKey: "INF-1",
    });
    const [row] = h.supervisor.sessions.withStandingNow(taskId, [restart]);
    const restarted = row ? renderWake(row) : "";
    expect(restarted).toContain("Deploy staging to production:");
    expect(restarted).not.toContain("Deploy prod to production:");
    expect(restarted).not.toContain("Deploy tonight to production:");
    // After the app restarts, the record's replies are read again, and the command's names none.
    h.supervisor.disposeAll();
    const next = reboot(h, async () => fakeCrewmate(), { tasks: h.tasks, inbox: h.inbox });
    next.setFirstmateHooks({ notifyOp: () => {}, retryConverse: () => {} });
    await next.sessions.resumeTask(taskId, "lane-resume");
    const [reopened] = next.sessions.withStandingNow(taskId, [restart]);
    const reread = reopened ? renderWake(reopened) : "";
    expect(reread).toContain("Deploy staging to production:");
    expect(reread).not.toContain("Deploy tonight to production:");
    await next.sessions.interruptCrewmate(taskId, "cancel");
    await tick();
    next.disposeAll();
  });
});
