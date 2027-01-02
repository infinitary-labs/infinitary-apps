import { createHash } from "node:crypto";
import { type ServerIntegrationKind, serverIntegrationHost } from "@shared/forgeKinds";

/**
 * A stable id per sign-in within the published integration id shape: a
 * host's first account by its host, each further one by its key
 * (`@shared/forgeAccounts`), which keeps the first one's id as it was.
 */
export function forgeIntegrationId(kind: ServerIntegrationKind, host: string): string {
  const facts = serverIntegrationHost(kind);
  if (facts.publicHostIsServerRow && host === facts.publicHost) return kind;
  const digest = createHash("sha256").update(host).digest("hex").slice(0, 12);
  return `${facts.serverIdPrefix}-${host.replace(/[^a-z0-9]/g, "-").slice(0, 26)}-${digest}`;
}
