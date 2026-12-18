import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type {
  IntegrationActionView,
  IntegrationsView,
  IntegrationView,
} from "@shared/integrations";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Upstream issue #496 (set every action of an MCP server at once): while a
 * press on one action waits for the home, the Every action line never marks a
 * choice Already set, in either direction, so no choice is inert beside a
 * permission the home has not saved or has not yet withdrawn.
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

const rule = (view: IntegrationsView, name: string, allowed: boolean): IntegrationsView => ({
  ...view,
  integrations: view.integrations.map((row) => ({
    ...row,
    actions: row.actions.map((entry) =>
      entry.name === name ? { ...entry, rule: allowed ? "allow" : "ask" } : entry,
    ),
  })),
});

test("a single action's press the home has not answered leaves the Every action choices actionable, in both directions", async () => {
  await openSize();
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:devices:this-mac", { ...VIEW, integrationActionRules: true });
  let view: IntegrationsView = { integrations: [server(actions)], addable: [] };
  bridge.answer("inf:integrations:list", () => view);
  bridge.answer("inf:integrations:places", () => ({ places: [], tasks: [] }));
  const held: ((allowed: boolean) => void)[] = [];
  bridge.answer(
    "inf:integrations:rule",
    (_id, name, allowed) =>
      new Promise<IntegrationsView>((resolve) => {
        held.push(() => {
          view = rule(view, name, allowed);
          bridge.push("inf:integrations", structuredClone(view));
          resolve(structuredClone(view));
        });
      }),
  );
  bridge.answer("inf:integrations:rules", () => view);
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  await userEvent.click(page.getByRole("button", { name: /Notes/ }).first());
  await expect.element(page.getByText("read_a")).toBeVisible();
  const every = (choice: "allow" | "ask" | "reads") =>
    document.querySelector<HTMLElement>(`[data-integration-every-rule="${choice}"]`);
  await vi.waitFor(() => expect(every("ask")?.getAttribute("aria-pressed")).toBe("true"));

  // Stored: every action asks. Pressed: write_a Always allowed, unanswered.
  await userEvent.click(page.getByRole("button", { name: "write_a: Asks you" }));
  await vi.waitFor(() => expect(every("ask")?.getAttribute("aria-pressed")).toBe("false"));
  await userEvent.click(page.getByRole("button", { name: m.settingsIntegrationsEveryAsk() }));
  await vi.waitFor(() => expect(bridge.requests("inf:integrations:rules")).toHaveLength(1));
  expect(bridge.requests("inf:integrations:rules")[0]?.[1]).toBe("ask");

  // The home saves it. Then write_a is pressed back to ask, unanswered: its stored rule still
  // allows it, so Ask for all must not read Already set although every action now draws as asking.
  held[0]?.(true);
  await expect.element(page.getByRole("button", { name: "write_a: Always allowed" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "write_a: Always allowed" }));
  await expect.element(page.getByRole("button", { name: "write_a: Asks you" })).toBeVisible();
  expect(every("ask")?.getAttribute("aria-pressed")).toBe("false");
  held[1]?.(false);
  await vi.waitFor(() => expect(every("ask")?.getAttribute("aria-pressed")).toBe("true"));

  // Allow then Ask on write_a before either reply: the newest press matches the stored rule,
  // but the first is still in flight, so Ask for all must stay unsettled.
  await userEvent.click(page.getByRole("button", { name: "write_a: Asks you" }));
  await userEvent.click(page.getByRole("button", { name: "write_a: Always allowed" }));
  await expect.element(page.getByRole("button", { name: "write_a: Asks you" })).toBeVisible();
  expect(every("ask")?.getAttribute("aria-pressed")).toBe("false");
  held[2]?.(true);
  held[3]?.(false);
  await vi.waitFor(() => expect(every("ask")?.getAttribute("aria-pressed")).toBe("true"));
});
