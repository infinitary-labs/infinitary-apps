/**
 * A provider's refusal that reaches the app only as a crewmate's report
 * (docs/inbox.md, "A refusal in a crewmate's report"; the captain's pick
 * "Start a task now to build it" on the session audit's finding 1). Each
 * case replays the Antigravity suspension's shape - a crewmate whose turn
 * ends normally with the provider's notice as its whole report - through a
 * real CrewSupervisor and reads the first mate's answer, the account hold,
 * the card and the move.
 */
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { describe, expect, it } from "vitest";
import { endTurn, fakeCrewmate, fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { idleLadderHarness, settle } from "../../../tests/helpers/idleLadderHarness";
import { crewRefusedArg, crewRefusedCardId } from "./refusedAccounts";

fakeCrewTimersEachTest();

/** Antigravity's words on the suspended account, as the crewmate handed them in. */
const NOTICE =
  "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";

const gemini = { provider: ANTIGRAVITY_PROVIDER_ID, id: "gemini-4-neon" };
const claude = { provider: "anthropic-claude", id: "claude-opus-5-5" };

describe("a provider's refusal in a crewmate's report", () => {
  const { stopped } = idleLadderHarness();

  async function onSuspendedAccount() {
    const holds: [string, boolean][] = [];
    const moved = fakeCrewmate({ model: claude });
    const harness = await stopped(
      {
        routedModel: gemini,
        crewmates: [moved],
        accounts: {
          selectForSpawn: (_taskId, provider) =>
            provider === claude.provider ? "acct_claude" : "acct_agy",
          reselectForResume: () => ({ changed: false }),
          labelOf: () => undefined,
        },
        movePick: (_shape, options) =>
          options.withoutProvider === gemini.provider ? claude : undefined,
        modelName: (model) => (model.id === claude.id ? "Claude Opus 5.5" : "Gemini 4 Neon"),
        serveability: {
          cutOff: () => undefined,
          providerName: (accountId) => (accountId === "acct_agy" ? "Antigravity" : "Claude"),
        },
        refusals: {
          set: async (key, refused) => {
            holds.push([key, refused]);
          },
          label: (key) => (key === "acct_agy" ? "Work Google account" : undefined),
        },
      },
      fakeCrewmate({ model: gemini }),
    );
    // The turn answered: no failure, no usage, the notice as its report.
    await endTurn(harness.crewmate, harness.taskId, NOTICE);
    return { ...harness, holds, moved };
  }

  it("is refused as before when the first mate gives no refusal", async () => {
    const { supervisor, taskId, holds, tasks } = await onSuspendedAccount();
    const answer = await supervisor.turns.unstick(taskId, "move");
    expect(answer).toMatchObject({ ok: false });
    expect(answer.text).toContain("is not stuck at its provider, so nothing changed");
    expect(holds).toEqual([]);
    expect(tasks.get(taskId)?.model).toBe(`${ANTIGRAVITY_PROVIDER_ID}/gemini-4-neon`);
  });

  it("holds the account, quotes the provider on one card, and moves the task off it", async () => {
    const { supervisor, taskId, tasks, holds } = await onSuspendedAccount();
    const key = tasks.get(taskId)?.key ?? taskId;

    const answer = await supervisor.turns.unstick(taskId, "move", NOTICE);
    await settle();
    await settle();

    expect(answer.ok).toBe(true);
    expect(answer.text).toContain(
      "Held Antigravity account Work Google account for crew work until the captain resumes it",
    );
    expect(holds).toEqual([["acct_agy", true]]);
    const card = supervisor.cards
      .snapshot()
      .find((each) => each.id === crewRefusedCardId("acct_agy"));
    expect(card?.title).toBe("Antigravity refused crew work on Work Google account");
    expect(card?.body).toContain(`<blockquote>${NOTICE}</blockquote>`);
    expect(card?.body).toContain(`read ${key}'s report as Antigravity refusing this account`);
    expect(card?.actions?.find((action) => action.id === "resume")?.effect).toEqual({
      kind: "host",
      op: "try-again",
      arg: crewRefusedArg("acct_agy"),
    });
    expect(tasks.get(taskId)?.model).toBe("anthropic-claude/claude-opus-5-5");
  });

  it("ends the hold where the account lives on the card's Resume", async () => {
    const { supervisor, taskId, holds } = await onSuspendedAccount();
    await supervisor.turns.unstick(taskId, "move", NOTICE);
    await settle();

    supervisor.hostOps.runHostOp({
      kind: "host",
      op: "try-again",
      arg: crewRefusedArg("acct_agy"),
    });
    await settle();

    expect(holds).toEqual([
      ["acct_agy", true],
      ["acct_agy", false],
    ]);
  });

  it("refuses a refusal given with restart, which would stay on the refusing account", async () => {
    const { supervisor, taskId, holds } = await onSuspendedAccount();
    const answer = await supervisor.turns.unstick(taskId, "restart", NOTICE);
    expect(answer).toMatchObject({ ok: false });
    expect(answer.text).toContain("goes with unstick move");
    expect(holds).toEqual([]);
  });
});
