import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionView, IntegrationView } from "@shared/integrations";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Upstream issue #496 (the captain's ask: set every action of an MCP server
 * at once): the Every action line over an open MCP server's actions draws
 * only where the first mate's computer lists `integration-action-rules`, and
 * a press there sends `inf:integrations:rules` for that server.
 */

const actions: IntegrationActionView[] = [
  { name: "read_a", label: "read_a", effect: "reads", enabled: true, rule: "ask" },
  { name: "write_a", label: "write_a", effect: "changes", enabled: true, rule: "ask" },
];
const MIXED = actions;
const server = (list: IntegrationActionView[]) =>
  ({
    id: "mcp-notes",
    kind: "mcp",
    name: "Notes",
    account: null,
    runs: "notes-server",
    runsRevision: "r".repeat(64),
    actionsRevision: "a".repeat(64),
    health: "ok",
    paused: false,
    actions: list,
  }) as IntegrationView;

const VIEW: ThisMac = {
  role: "view",
  name: "Mac mini",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
};

async function openRow(home?: ThisMac) {
  await openSize();
  const bridge = fakeBridge(freshHome());
  if (home) bridge.answer("inf:devices:this-mac", home);
  const view = { integrations: [server(MIXED)], addable: [] };
  bridge.answer("inf:integrations:list", () => view);
  bridge.answer("inf:integrations:places", () => ({ places: [], tasks: [] }));
  bridge.answer("inf:integrations:rules", () => view);
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  await userEvent.click(page.getByRole("button", { name: /Notes/ }).first());
  await expect.element(page.getByText("read_a")).toBeVisible();
  return bridge;
}

test("the line draws over the actions of a home that lists the change and saves Allow reads and Always allow all with the digest seen", async () => {
  const bridge = await openRow({ ...VIEW, integrationActionRules: true });
  await userEvent.click(page.getByRole("button", { name: m.settingsIntegrationsEveryReads() }));
  await vi.waitFor(() =>
    expect(bridge.requests("inf:integrations:rules")).toEqual([
      ["mcp-notes", "reads", "r".repeat(64), "a".repeat(64)],
    ]),
  );
  // Always allow all asks twice and sends the same digest (one window per file, so one test).
  const allow = page.getByRole("button", { name: m.settingsIntegrationsEveryAllow() });
  await userEvent.click(allow);
  expect(bridge.requests("inf:integrations:rules")).toHaveLength(1);
  await userEvent.click(allow);
  await vi.waitFor(() =>
    expect(bridge.requests("inf:integrations:rules")[1]).toEqual([
      "mcp-notes",
      "allow",
      "r".repeat(64),
      "a".repeat(64),
    ]),
  );
});
