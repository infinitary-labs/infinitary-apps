import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { undeclaredIntegrationMessage } from "@shared/personal/manifest";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationSettingsStore, IntegrationsService } from "../integrations";
import { PanelAsks } from "../integrations/panelAsks";
import { mcpIntegration } from "../integrations/providers/mcp/mcpIntegration";
import { PersonalStore } from "../personal/personalStore";
import type { SecretsSettings } from "../secrets/settings";
import { forkChildProcess } from "../sql/forkChildProcess";
import { PanelRuntimes } from "./panelRuntimes";
import { PanelStops } from "./panelStops";

vi.setConfig({ testTimeout: 10_000 });

const opened: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of opened.splice(0)) await close();
});

// One case keeps the saved Secrets reference from the panel setup for the locked and unlocked cold starts.
it("holds a scoped panel call for a single approval and refuses locked cold starts", async () => {
  const root = scratchDir("panel-balance-");
  const secrets = integrationKeys({ answer: undefined });
  let service: IntegrationsService;
  const panelAsks = new PanelAsks(root);
  const h = setup(fakeCrewmate(), {
    sendTakenIntegrationAsk: (row, taken, choice, picked) =>
      service.sendTaken(row, taken, choice, picked),
    panelAskAnswered: (id, declined) => panelAsks.answered(id, declined),
  });
  const openService = (keys: SecretsSettings) => {
    const binding = mcpIntegration({
      root,
      env: () => ({ PATH: process.env.PATH ?? "", HOME: root }),
      belowUi: (file, args) => ({ file, args: [...args] }),
      cwd: () => root,
      version: "0.0.0-test",
      changed: () => service?.changed(),
      keys,
    });
    return new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      asks: {
        keep: (id, ask) => h.tasks.delivery.keepWriteAsk(id, ask),
        keepForPanel: (ask) => {
          const held = ask.panel && panelAsks.held(ask.panel.key, ask.integration, ask.action);
          if (held) return { held: held.state };
          const card = h.supervisor.integrationAsks.askIntegrationForPanel(ask);
          panelAsks.asking(ask, card);
          return { card };
        },
        take: (id, ask) => h.tasks.delivery.takeWriteAsk(id, ask),
        record: (id, ask, outcome) => h.tasks.delivery.recordWriteAskOutcome(id, ask, outcome),
      },
    });
  };
  service = openService(secrets.keys);
  let runtimes: PanelRuntimes | undefined;
  opened.push(async () => {
    runtimes?.disposeAll();
    await service.dispose();
  });
  const counter = join(root, "calls.txt");
  writeFileSync(counter, "");
  const lines = () => readFileSync(counter, "utf8").trim().split("\n").filter(Boolean);
  const standIn = resolve("tests/helpers/panelBalanceStandIn.ts");
  const { id } = await service.add("mcp", {
    name: "Balance",
    runs: `BALANCE_KEY=disposable-balance-key '${process.execPath}' '${standIn}' '${counter}'`,
  });
  const saved = readFileSync(join(root, "mcp.json"), "utf8");
  expect(saved).toContain("{secret:");
  expect(saved).not.toContain("disposable-balance-key");
  const reach = service.forPanel({
    key: "yours:balance",
    title: "Balance",
    uses: [{ integration: "Balance", actions: ["read_balance"], why: "Shows the balance." }],
  });
  runtimes = new PanelRuntimes({
    spawner: forkChildProcess(fileURLToPath(new URL("./panelProcess.ts", import.meta.url))),
    stops: new PanelStops(h.db),
    beatMs: 100,
    silenceMs: 10_000,
    killWaitMs: 1_000,
  });
  const entry = join(root, "panel.mjs");
  writeFileSync(
    entry,
    `export const actions = {
    read: (_input, { integrations }) => integrations.call("Balance", "read_balance", {}),
    other: (_input, { integrations }) => integrations.call("Balance", "other_action", {}),
  };`,
  );
  const runtime = await runtimes.start(
    { source: "yours", id: "balance", runtime: "live", version: "v1" },
    entry,
    {
      store: new PersonalStore(h.db).forExtension("balance"),
      sql: async () => ({ columns: [], rows: [], truncated: false, elapsedMs: 0 }),
      log: () => {},
      integrations: {
        list: async () => reach.list(),
        show: async (name) => reach.show(name),
        call: (name, action, input) => reach.call(name, action, input),
      },
    },
  );
  const before = lines();
  await expect(runtime.invoke("other", null)).resolves.toEqual({
    text: undeclaredIntegrationMessage("Balance", { action: "other_action" }),
    refused: "refused",
  });
  expect(h.supervisor.cards.snapshot().filter((item) => item.title.includes("Balance"))).toEqual(
    [],
  );
  expect(lines()).toEqual(before);
  expect(((await runtime.invoke("read", null)) as { refused?: string }).refused).toBe("refused");
  expect(lines().filter((line) => line === "read")).toHaveLength(0);
  const card = h.supervisor.cards.snapshot().find((item) => item.title.includes("Balance"));
  if (!card) throw new Error("The panel call did not raise an approval card.");
  const row = h.tasks.capture.openCardTaskFor(card.id);
  const ask = row?.delivery?.writeAsks?.[0];
  if (!row || !ask) throw new Error("The approval did not keep its call.");
  expect(card.actions.find((action) => action.id === "once")?.label).toBe("Only this time");
  h.supervisor.cardActions.act(card.id, "once");
  const outcome = () =>
    h.tasks.get(row.id)?.delivery?.writeAsks?.find((item) => item.id === ask.id)?.outcome;
  await vi.waitFor(() => expect(outcome()).toBeDefined());
  expect(outcome()?.kind).toBe("ran");
  expect(lines().filter((line) => line === "read")).toHaveLength(1);
  expect((await service.sendAsk(row.id, ask.id, "once")).ok).toBe(false);
  expect(lines().filter((line) => line === "read")).toHaveLength(1);
  expect(((await runtime.invoke("read", null)) as { refused?: string }).refused).toBe("refused");
  const fresh = h.supervisor.cards.snapshot().filter((item) => item.title.includes("Balance"));
  expect(fresh).toHaveLength(1);
  expect(fresh[0]?.id).not.toBe(card.id);
  expect(lines().filter((line) => line === "read")).toHaveLength(1);
  if (!fresh[0]) throw new Error("The fresh call did not raise an approval card.");
  const freshRow = h.tasks.capture.openCardTaskFor(fresh[0].id);
  const freshAsk = freshRow?.delivery?.writeAsks?.[0];
  if (!freshRow || !freshAsk) throw new Error("The fresh approval did not keep its call.");
  h.supervisor.cardActions.act(fresh[0].id, "once");
  const freshOutcome = () =>
    h.tasks.get(freshRow.id)?.delivery?.writeAsks?.find((item) => item.id === freshAsk.id)?.outcome;
  await vi.waitFor(() => expect(freshOutcome()).toBeDefined());
  expect(freshOutcome()?.kind).toBe("ran");
  expect(lines().filter((line) => line === "read")).toHaveLength(2);
  service.setRule(
    id,
    "read_balance",
    true,
    service.view().integrations.find((row) => row.id === id)?.runsRevision,
  );
  runtimes.disposeAll();
  await service.dispose();
  const beforeLocked = lines();
  secrets.custody.state = "locked";
  service = openService(secrets.restart());
  const locked = await service.call(
    { kind: "firstmate" },
    "Balance",
    "read_balance",
    {},
    "Read the balance.",
  );
  expect(locked.refused).toBe("refused");
  expect(locked.text).toContain("Secrets is locked");
  expect(lines()).toEqual(beforeLocked);
  expect(readFileSync(join(root, "mcp.json"), "utf8")).not.toContain("disposable-balance-key");
  await service.dispose();
  secrets.custody.state = "open";
  service = openService(secrets.restart());
  await service.check(id);
  expect(service.view().integrations.find((row) => row.id === id)?.health).toBe("ok");
  expect(lines().filter((line) => line === "start").length).toBeGreaterThan(
    beforeLocked.filter((line) => line === "start").length,
  );
  expect(secrets.cards).toEqual([]);
});
