import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startBindingMessages } from "../../../tests/helpers/bindingClaudeMessages";
import { notifyProse, setup } from "../../../tests/helpers/firstmateHarness";
import { startLitellmGateway } from "../../../tests/helpers/litellmClaudeGateway";
import { SEAT_COMMAND_TOOL_NAME } from "../axi/seatCommands";
import { input, vault } from "../pi/customApiAccountsFixture";
import { createPiSessionFactory } from "../pi/session";
import type { ModelSession, SessionSpec } from "../session/session";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";

it("keeps a warm Chat Completions background request at low (#3136)", async () => {
  const lab = await startLitellmGateway({
    reply: () => ({ text: "The inventory is up to date." }),
  });
  try {
    await expectLowBackground(
      input(lab.baseUrl, "openai-completions"),
      {
        id: "claude-opus-5-5",
        context: 200_000,
        output: 32_000,
        reasoningChoice: "find",
        cacheRetention: "short",
      },
      () =>
        lab.requests
          .filter(({ path }) => path === "/v1/chat/completions")
          .map(({ body }) => body.reasoning_effort),
    );
  } finally {
    await lab.close();
  }
});

it("keeps a warm Messages background request at low when caching is off (#3136)", async () => {
  const lab = await startBindingMessages({ tool: SEAT_COMMAND_TOOL_NAME, calls: 0 });
  try {
    await expectLowBackground(
      input(lab.baseUrl, "anthropic-messages"),
      {
        id: "claude-sonnet-4-6",
        context: 131_072,
        output: 16_384,
        reasoningProfile: "anthropic/claude-sonnet-4-6",
        cacheRetention: "none",
      },
      () =>
        lab.requests.map(
          ({ body }) => (body.output_config as { effort?: string } | undefined)?.effort,
        ),
    );
  } finally {
    await lab.close();
  }
});

async function expectLowBackground(
  connection: ReturnType<typeof input>,
  line: ReturnType<typeof input>["models"][number],
  sentLevels: () => unknown[],
): Promise<void> {
  const world = vault();
  const draft = world.vault.customPrepare({ ...connection, models: [line] });
  const draftId = draft.draftId ?? "";
  const check = await world.vault.customCheck(draftId, line.id);
  expect(check.models[0]).toMatchObject({ checked: true });
  const account = await world.vault.customSave(draftId, false);
  const runtime = await world.vault.runtimeFor(account.id);
  const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
  const model = { provider: account.providerId, id: line.id };
  const epoch = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(epoch);
  const host = setup({
    availableModels: () => [model],
    piSeat: (spec) => factory.open({ ...spec, binding: { backend: "pi", runtime } }),
  });
  const before = sentLevels().length;
  try {
    await host.agent.converse("Summarize the latest inventory count.");
    await vi.waitFor(() => expect(host.turns).toHaveLength(1));
    clock.mockReturnValue(epoch + 120_000);
    notifyProse(host.db, host.agent, "The scheduled inventory count is ready.", "scheduled");
    await vi.waitFor(() => expect(host.turns).toHaveLength(2));
    expect(host.turns.map(({ failed }) => failed)).toEqual([false, false]);
    expect(sentLevels().slice(before)).toEqual(["medium", "low"]);
  } finally {
    clock.mockRestore();
    await host.agent.dispose();
  }
}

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
    if (opened?.spec.shape.turns !== "rolling") throw new Error("No rolling seat opened");
    const { cwd } = opened.spec;
    const record = opened.spec.shape.record;
    const resume = opened.session.resume();
    if (!resume) throw new Error("The seat kept no conversation to resume");
    await agent.dispose();
    const reopened = setup({
      availableModels: () => [model],
      piSeat: (next) =>
        factory.open({
          ...next,
          // A restart keeps the home folder; each harness makes its own, and Claude
          // refuses the thinking of a conversation whose instructions name another.
          cwd,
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
