import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startBindingMessages } from "../../../tests/helpers/bindingClaudeMessages";
import { notifyProse, setup } from "../../../tests/helpers/firstmateHarness";
import { SEAT_COMMAND_TOOL_NAME } from "../axi/seatCommands";
import { input, vault } from "../pi/customApiAccountsFixture";
import { createPiSessionFactory } from "../pi/session";
import type { ModelSession, SessionSpec } from "../session/session";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";

it("keeps the cache warm without renewing the effort window or raising report-only turns (#3136, #2479)", async () => {
  const lab = await startBindingMessages({ tool: SEAT_COMMAND_TOOL_NAME, calls: 0 });
  let agent: ReturnType<typeof setup>["agent"] | undefined;
  try {
    const world = vault();
    const id = "claude-sonnet-4-6";
    const draft = world.vault.customPrepare({
      ...input(lab.baseUrl, "anthropic-messages"),
      models: [{ id, context: 131_072, output: 16_384, reasoningProfile: `anthropic/${id}` }],
    });
    expect(draft.draftId).toBeDefined();
    await world.vault.customCheck(draft.draftId ?? "", id);
    const account = await world.vault.customSave(draft.draftId ?? "", false);
    const runtime = await world.vault.runtimeFor(account.id);
    const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
    const model = { provider: account.providerId, id };
    const epoch = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(epoch);
    let opened: { spec: SessionSpec; session: ModelSession } | undefined;
    const host = setup({
      availableModels: () => [model],
      piSeat: async (spec) => {
        const session = await factory.open({ ...spec, binding: { backend: "pi", runtime } });
        opened = { spec, session };
        return session;
      },
    });
    agent = host.agent;
    const inbox = new InboxStore(host.db);
    const sentBefore = lab.requests.length;
    const waitForTurn = async (n: number) => {
      await vi.waitFor(() => expect(host.turns).toHaveLength(n));
      expect(lab.requests.slice(sentBefore)).toHaveLength(n);
    };
    const efforts = () => lab.requests.slice(sentBefore).map(({ body }) => body.output_config);

    await agent.converse("Summarize what finished in this project.");
    await waitForTurn(1);
    clock.mockReturnValue(epoch + 240_000);
    notifyProse(host.db, agent, "A scheduled check-back is due.", "scheduled");
    await waitForTurn(2);
    clock.mockReturnValue(epoch + 299_999);
    notifyProse(host.db, agent, "A command returned its result.", "agent");
    await waitForTurn(3);
    clock.mockReturnValue(epoch + 300_000);
    notifyProse(host.db, agent, "A second command returned its result.", "agent");
    await waitForTurn(4);

    inbox.enqueueWake(
      FIRSTMATE_RECIPIENT,
      "The maintainer asked for a test run.",
      "crewmate-report",
      "t1",
    );
    inbox.enqueue(FIRSTMATE_RECIPIENT, "What did the maintainer ask for?", undefined, "captain");
    agent.pokeInbox();
    await waitForTurn(5);
    notifyProse(host.db, agent, "A test run succeeded.", "crewmate-report", "t1");
    await waitForTurn(6);
    await agent.converse("What is still waiting on me?");
    await waitForTurn(7);
    if (!opened || opened.spec.shape.turns !== "rolling") throw new Error("No rolling seat opened");
    const record = opened.spec.shape.record;
    const resume = opened.session.resume();
    if (!resume) throw new Error("The seat kept no conversation to resume");
    await agent.dispose();
    const reopened = setup({
      availableModels: () => [model],
      piSeat: (next) =>
        factory.open({
          ...next,
          binding: { backend: "pi", runtime },
          shape: { turns: "rolling", record: { ...record, resume } },
        }),
    });
    agent = reopened.agent;
    notifyProse(reopened.db, agent, "A check-back is now due after restart.", "scheduled");
    await vi.waitFor(() => expect(reopened.turns).toHaveLength(1));
    expect(efforts()).toEqual([
      { effort: "medium" },
      { effort: "medium" },
      { effort: "medium" },
      { effort: "low" },
      { effort: "medium" },
      { effort: "low" },
      { effort: "medium" },
      { effort: "low" },
    ]);
  } finally {
    vi.restoreAllMocks();
    await agent?.dispose();
    await lab.close();
  }
});
