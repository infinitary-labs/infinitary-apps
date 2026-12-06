import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { SAMPLE_NOTES } from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";

/**
 * SCR-56: a call waits 60 seconds for a server's answer unless the server's
 * line sets `MCP_CALL_TIMEOUT` (seconds), so a slow tool can finish. The
 * default itself is `callTimeoutMs`'s test in runs.test.ts.
 */

vi.setConfig({ testTimeout: 15_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const STAND_IN = resolve(__dirname, "../../../../../tests/helpers/mcpStandIn.ts");
const task = { kind: "task", taskId: "task-1" } as const;
const services: IntegrationsService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose();
});

/** A stand-in whose list_notes answers 2.5 seconds late, added with the given limit word. */
async function slowServer(limit: string) {
  const root = scratchDir("mcp-call-timeout");
  const file = join(root, "notes.json");
  writeFileSync(file, JSON.stringify({ notes: SAMPLE_NOTES }));
  const service = new IntegrationsService({
    bindings: [
      mcpIntegration({
        root,
        env: () => hostEnv(),
        belowUi: (program, args) => atUtilityQos(program, args),
        cwd: () => root,
        version: "0.0.0-test",
        changed: () => {},
      }),
    ],
    store: new IntegrationSettingsStore(root),
    asks: {
      keep: () => {},
      take: () => ({ refused: "not taken here" }),
      record: () => {},
    },
  });
  services.push(service);
  const runs = `${limit}NOTES_DELAY_MS=2500 '${process.execPath}' '${STAND_IN}' stdio legacy '${file}'`;
  await service.add("mcp", { name: "Notes", runs });
  allowIntegrationReads(service);
  return () => service.call(task, "Notes", "list_notes", {}, "To list the notes.");
}

describe("an MCP server's call time limit", () => {
  it("lets a call wait as long as its line's limit says", async () => {
    const call = await slowServer("MCP_CALL_TIMEOUT=8 ");
    expect((await call()).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
  });

  it("stops a call at the limit its line sets", async () => {
    const call = await slowServer("MCP_CALL_TIMEOUT=1 ");
    expect((await call()).text).not.toContain(SAMPLE_NOTES[0]);
  });
});
