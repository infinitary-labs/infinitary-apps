import {
  INTEGRATIONS_MCP_WORDS,
  type IntegrationView,
  isUnencryptedMcpAddress,
} from "@shared/integrations";
import { Badge } from "../design";

/**
 * An MCP server reached over plain http beyond this computer
 * (docs/integrations.md, "Settings -> Integrations"). Both read only the
 * row's or the form's own `runs` line, so the view's shape stays as it was.
 */
export function McpUnencryptedBadge({ integration }: { integration: IntegrationView }) {
  if (integration.kind !== "mcp" || !isUnencryptedMcpAddress(integration.runs ?? "")) return null;
  return <Badge tone="warn">{INTEGRATIONS_MCP_WORDS.unencrypted}</Badge>;
}

export function McpHttpWarning({ runs }: { runs: string }) {
  if (!isUnencryptedMcpAddress(runs)) return null;
  return (
    <div
      data-integration-mcp-http-warning=""
      style={{ color: "var(--warn)", marginTop: "var(--space-1)" }}
    >
      {INTEGRATIONS_MCP_WORDS.unencryptedNotice}
    </div>
  );
}
