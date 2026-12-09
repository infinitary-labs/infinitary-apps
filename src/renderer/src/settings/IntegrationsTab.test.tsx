import { inLanguage } from "@shared/i18n/current";
import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATIONS_MCP_WORDS,
  type IntegrationView,
  integrationViewSchema,
  isUnencryptedMcpAddress,
} from "@shared/integrations";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IntegrationRow } from "./IntegrationsTab";
import { McpAddForm } from "./McpAddForm";

function mcpRow(runs: string, overrides: Partial<IntegrationView> = {}): IntegrationView {
  return {
    id: "mcp-notes",
    kind: "mcp",
    name: "Office Notes",
    runs,
    account: null,
    health: "ok",
    paused: false,
    actions: [
      { name: "list_notes", label: "List notes", effect: "reads", rule: "ask", enabled: true },
    ],
    events: [],
    ...overrides,
  };
}

function renderRow(integration: IntegrationView): string {
  return renderToStaticMarkup(
    <IntegrationRow
      integration={integration}
      open={false}
      busy={false}
      onToggle={() => {}}
      onSignIn={() => {}}
      onCheck={() => {}}
      onPause={() => {}}
      onRemove={() => {}}
    />,
  );
}

describe("Settings -> Integrations MCP private plain HTTP UX", () => {
  it("flags only non-loopback plain http MCP addresses as unencrypted", () => {
    expect(isUnencryptedMcpAddress("http://192.168.1.50:8080/mcp")).toBe(true);
    expect(isUnencryptedMcpAddress("http://10.0.0.5/mcp")).toBe(true);
    expect(isUnencryptedMcpAddress("http://172.16.0.1/mcp")).toBe(true);
    expect(isUnencryptedMcpAddress("http://100.64.0.1/mcp")).toBe(true);
    expect(isUnencryptedMcpAddress("http://[fd00::1]:8080/mcp")).toBe(true);
    expect(isUnencryptedMcpAddress("http://mcp.office.internal/mcp")).toBe(true);
    expect(isUnencryptedMcpAddress("  HTTP://192.168.1.50/mcp  ")).toBe(true);

    expect(isUnencryptedMcpAddress("http://127.0.0.1:8080/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("http://127.1.2.3:8080/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("http://localhost:3000/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("http://sub.localhost/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("http://[::1]:3000/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("http://[::ffff:127.0.0.1]:3000/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("https://192.168.1.50/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("https://mcp.office.internal/mcp")).toBe(false);
    expect(isUnencryptedMcpAddress("npx -y @example/mcp-server")).toBe(false);
    expect(isUnencryptedMcpAddress("http://")).toBe(false);
    expect(isUnencryptedMcpAddress("http://192.168.1.50 --stdio")).toBe(false);
  });

  it("shows warn-toned unencrypted badge only on saved non-loopback http MCP rows without changing the wire schema", () => {
    const privateRow = mcpRow("http://192.168.1.50:8080/mcp");
    expect(integrationViewSchema.parse(privateRow)).toEqual(privateRow);

    const privateHtml = renderRow(privateRow);
    expect(privateHtml).toContain(INTEGRATIONS_MCP_WORDS.unencrypted);
    expect(privateHtml).toContain("var(--warn)");

    const pausedHtml = renderRow(mcpRow("http://[fd00::1]:8080/mcp", { paused: true }));
    expect(pausedHtml).toContain(INTEGRATIONS_MCP_WORDS.unencrypted);
    expect(pausedHtml).toContain(m.settingsIntegrationsPaused());

    for (const safeRuns of [
      "http://127.0.0.1:8080/mcp",
      "http://localhost:3000/mcp",
      "https://192.168.1.50:8080/mcp",
      "npx -y @example/mcp-server",
    ]) {
      const safeHtml = renderRow(mcpRow(safeRuns));
      expect(safeHtml).not.toContain(INTEGRATIONS_MCP_WORDS.unencrypted);
      expect(safeHtml).not.toContain("var(--warn)");
    }
  });

  it("shows updated runs hint and renders inline warning in McpAddForm only for non-loopback http input", () => {
    const privateForm = renderToStaticMarkup(
      <McpAddForm
        preset={{ server: { name: "Office", runs: "http://192.168.1.50:8080/mcp" }, go: false }}
        attempts
        ownApps
        waiting={null}
        onSigningIn={() => {}}
        onAdded={() => {}}
        onCancel={() => {}}
      />,
    );
    const text = privateForm.replaceAll("&#x27;", "'");
    expect(text).toContain(INTEGRATIONS_MCP_WORDS.runsHint);
    expect(privateForm).toContain("data-integration-mcp-http-warning");
    expect(text).toContain(INTEGRATIONS_MCP_WORDS.unencryptedNotice);
    expect(privateForm).toContain("var(--warn)");

    for (const quietRuns of [
      "http://127.0.0.1:8080/mcp",
      "http://localhost:3000/mcp",
      "https://mcp.office.internal/mcp",
      "npx -y @example/mcp-server",
    ]) {
      const quietForm = renderToStaticMarkup(
        <McpAddForm
          preset={{ server: { name: "Safe", runs: quietRuns }, go: false }}
          attempts
          ownApps
          waiting={null}
          onSigningIn={() => {}}
          onAdded={() => {}}
          onCancel={() => {}}
        />,
      );
      expect(quietForm).not.toContain("data-integration-mcp-http-warning");
      expect(quietForm).not.toContain(INTEGRATIONS_MCP_WORDS.unencryptedNotice);
    }
  });

  it("renders translated unencrypted badge and warning in localized UI languages", () => {
    for (const language of ["zh-Hans", "ar"] as const) {
      inLanguage(language, () => {
        const rowHtml = renderRow(mcpRow("http://192.168.1.50:8080/mcp"));
        expect(rowHtml).toContain(m.integrationsMcpUnencrypted());
        expect(rowHtml).not.toContain(">unencrypted<");

        const formHtml = renderToStaticMarkup(
          <McpAddForm
            preset={{ server: { name: "Office", runs: "http://192.168.1.50:8080/mcp" }, go: false }}
            attempts
            ownApps
            waiting={null}
            onSigningIn={() => {}}
            onAdded={() => {}}
            onCancel={() => {}}
          />,
        );
        expect(formHtml).toContain(m.integrationsMcpPrivateHttpNotice());
        expect(formHtml).toContain(m.integrationsMcpRunsHint());
      });
    }
  });
});
