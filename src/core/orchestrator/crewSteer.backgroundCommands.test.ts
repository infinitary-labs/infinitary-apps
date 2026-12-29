import { expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";

fakeCrewTimersEachTest();

// Outside issue #2737: guidance must reach the session before Pi's tool returns to its steer queue.
it.each([
  { backend: "pi", profile: PI_CONTROL_PROFILE, via: "crewmate tab", moves: true },
  { backend: "pi", profile: PI_CONTROL_PROFILE, via: "card reply", moves: true },
  { backend: "claude", profile: CLAUDE_CONTROL_PROFILE, via: "card reply", moves: false },
])(
  "delivers $via before releasing any waiting host shell",
  async ({ backend, profile, via, moves }) => {
    const crewmate = fakeCrewmate({
      controlProfile: profile,
      ...(backend === "claude" ? { resume: { backend, sessionId: "s1" } } : {}),
    });
    const readsBeforeRelease: string[] = [];
    crewmate.backgroundCommands = async () => {
      readsBeforeRelease.push(...crewmate.steer.mock.calls.map(([text]) => text));
      return true;
    };
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Check the Windows build",
      intent: intentOf("Run the release checks."),
    });
    await tick();
    const steer = "The checks failed on Windows. Report the first failure.";
    if (via === "card reply") {
      h.specs[0]?.onCard?.({
        title: "Release checks",
        body: "<p>Checking the build.</p>",
        actions: [],
      });
      await tick();
      const card = h.cards().find(({ title }) => title === "Release checks");
      if (!card) throw new Error("The crewmate's card was not shown.");
      h.supervisor.cardActions.replyToCard(card.id, steer);
    } else {
      await h.supervisor.steer.steerFromCrewmateTab(taskId, steer);
    }
    await tick();
    expect(crewmate.steer.mock.calls[0]?.[0]).toContain(steer);
    expect(readsBeforeRelease).toEqual(moves ? [expect.stringContaining(steer)] : []);
  },
);
