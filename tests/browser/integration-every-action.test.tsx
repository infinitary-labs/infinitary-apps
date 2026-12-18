import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionView, IntegrationView } from "@shared/integrations";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { EveryAction, type EveryRule } from "../../src/renderer/src/settings/IntegrationRule";

/**
 * Upstream issue #496 (the captain's ask: set every action of an MCP server
 * at once): Settings -> Integrations draws an Every action line over an open
 * MCP server's actions. Always allow all asks twice and names what it covers,
 * Ask for all and Allow reads, ask for changes save at once, Off actions are
 * not counted and already-set choices read as set.
 */

const action = (
  name: string,
  effect: IntegrationActionView["effect"],
  rule: IntegrationActionView["rule"] = "ask",
  enabled = true,
): IntegrationActionView => ({ name, label: name, effect, enabled, rule });

const REV_A = "a".repeat(64);
const REV_B = "b".repeat(64);

const server = (
  actions: IntegrationActionView[],
  kind: IntegrationView["kind"] = "mcp",
  actionsRevision: string | undefined = REV_A,
) =>
  ({
    actionsRevision,
    id: "mcp-notes",
    kind,
    name: "Notes",
    account: null,
    runs: "notes-server",
    health: "ok",
    paused: false,
    actions,
  }) as IntegrationView;

function draw(integration: IntegrationView) {
  const calls: [EveryRule, string | undefined][] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (next: IntegrationView) =>
    flushSync(() =>
      root.render(
        <EveryAction integration={next} onRules={(rule, seen) => calls.push([rule, seen])} />,
      ),
    );
  show(integration);
  return {
    calls,
    show,
    host,
    button: (rule: EveryRule) =>
      host.querySelector<HTMLButtonElement>(
        `[data-integration-every-rule="${rule}"]`,
      ) as HTMLButtonElement,
    done: () => {
      root.unmount();
      host.remove();
    },
  };
}

const MIXED = [
  action("read_a", "reads"),
  action("read_b", "reads"),
  action("write_a", "changes"),
  action("send_a", "sends"),
  action("old_send", "sends", "ask", false),
];

test("the first press of Always allow all arms and names what it covers, the second saves", async () => {
  const line = draw(server(MIXED));
  const allow = line.button("allow");
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  // Four actions are on; the Off send is not counted, and two of the four change or send.
  expect(line.host.textContent).toContain(
    m.settingsIntegrationsEveryAllowArmed({ on: 4, changes: "2" }),
  );
  expect(allow).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([["allow", REV_A]]);
  expect(allow).toHaveFocus();
  line.done();
});

test("Escape takes the arming back, and so does the focus leaving", async () => {
  const line = draw(server(MIXED));
  const allow = line.button("allow");
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.host.querySelector("[role=status]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(line.host.querySelector("[role=status]")).toBeNull();
  await userEvent.keyboard("{Enter}");
  await userEvent.tab();
  expect(line.host.querySelector("[role=status]")).toBeNull();
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  line.done();
});

test("Ask for all and Allow reads, ask for changes save on one press", async () => {
  const line = draw(server(MIXED.map((entry) => ({ ...entry, rule: "allow" as const }))));
  await userEvent.click(line.button("ask"));
  await userEvent.click(line.button("reads"));
  expect(line.calls).toEqual([
    ["ask", undefined],
    ["reads", REV_A],
  ]);
  line.done();
});

test("an arming does not come back when the first subject returns without a blur (A, B, A)", async () => {
  const line = draw(server(MIXED));
  const allow = line.button("allow");
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.host.querySelector("[role=status]")).not.toBeNull();
  line.show(server(MIXED, "mcp", REV_B));
  expect(line.host.querySelector("[role=status]")).toBeNull();
  line.show(server(MIXED, "mcp", REV_A));
  expect(line.host.querySelector("[role=status]")).toBeNull();
  expect(allow).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  expect(line.host.querySelector("[role=status]")).not.toBeNull();
  line.done();
});

test("a changed actions digest, a changed count or another row takes the arming back without saving", async () => {
  const line = draw(server(MIXED));
  const allow = line.button("allow");
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.host.querySelector("[role=status]")).not.toBeNull();
  // A tool refresh changed the digest, the counts are the same: the person read a roster that is gone.
  line.show(server(MIXED, "mcp", REV_B));
  expect(line.host.querySelector("[role=status]")).toBeNull();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  expect(line.host.querySelector("[role=status]")).not.toBeNull();
  // The same digest and counts under another connection is another row.
  line.show({ ...server(MIXED, "mcp", REV_B), id: "mcp-other" } as IntegrationView);
  expect(line.host.querySelector("[role=status]")).toBeNull();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  // The same row redrawn with the same digest keeps what was armed, and the confirm names that digest.
  line.show({ ...server(MIXED, "mcp", REV_B), id: "mcp-other" } as IntegrationView);
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([["allow", REV_B]]);
  line.done();
});

test("a button whose rule every on action already holds reads as already set and does nothing", async () => {
  const line = draw(
    server([
      action("read_a", "reads", "allow"),
      action("write_a", "changes", "ask"),
      action("old_write", "changes", "allow", false),
    ]),
  );
  const reads = line.button("reads");
  expect(reads.getAttribute("aria-pressed")).toBe("true");
  expect(reads.textContent).toContain(m.settingsIntegrationsEverySet());
  expect(line.button("ask").getAttribute("aria-pressed")).toBe("false");
  reads.click();
  expect(line.calls).toEqual([]);
  line.done();
});

test("with every action off the buttons are disabled, and a server with no actions draws no line", async () => {
  const off = draw(server(MIXED.map((entry) => ({ ...entry, enabled: false }))));
  expect(off.button("allow").disabled).toBe(true);
  expect(off.button("ask").disabled).toBe(true);
  off.done();
  const none = draw(server([]));
  expect(none.host.innerHTML).toBe("");
  none.done();
});
