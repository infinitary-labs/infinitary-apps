import { invokeContract } from "@shared/ipc";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreDispatch } from "../dispatcher";
import { integrationHandlers } from "../dispatcher/integrationHandlers";
import { IntegrationSettingsStore, IntegrationsService } from "../integrations";
import type { IntegrationActionSpec, IntegrationBinding } from "../integrations/binding";

const spec = (name: string, effect: IntegrationActionSpec["effect"]): IntegrationActionSpec => ({
  name,
  label: name,
  effect,
  description: `Does ${name}.`,
  input: z.strictObject({}),
});

// An address (remote) MCP server's row has no `runsRevision`, so a paired view's
// `inf:integrations:rules` request carries undefined in the revision slot, which its JSON link
// sends as null. The home reads it as no revision and still hands the digest seen on.
it("takes a paired view's Always allow all for a remote server whose row has no runs revision", async () => {
  const setRules = vi.fn(() => ({ integrations: [], addable: [] }));
  const handlers = integrationHandlers(
    { integrations: { setRules } } as never,
    undefined,
    () => {},
  );
  const channel = "inf:integrations:rules";
  const at = await home({
    dispatch: (async (name, args) => {
      if (name !== channel) throw new Error("Unexpected request");
      const request = invokeContract[channel].request.parse(args);
      return handlers[channel](...request);
    }) as CoreDispatch,
  });
  const view = await connectClient(await at.join(), {});
  const seen = "a".repeat(64);
  await view.invoke(channel, ["mcp-linear", "allow", undefined, seen]);
  expect(setRules).toHaveBeenCalledWith("mcp-linear", "allow", undefined, seen);
  await view.close();
});

// Issue 496 and INA-3 (current actions only): a paired view's press drawn before the server
// listed something new reaches the real service over the same link and saves no grant.
it("refuses a paired view's Always allow all drawn before the server's actions changed, saving nothing", async () => {
  const listed = [spec("list_notes", "reads"), spec("add_note", "changes")];
  const store = new IntegrationSettingsStore(scratchDir("infinitary-paired-rules-"));
  const binding: IntegrationBinding = {
    kind: "mcp",
    many: true,
    connections: () => [
      { id: "mcp-notes", name: "Notes", account: null, health: "ok", actions: listed },
    ],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "" }),
  };
  const service = new IntegrationsService({ bindings: [binding], store });
  const handlers = integrationHandlers({ integrations: service } as never, undefined, () => {});
  const channel = "inf:integrations:rules";
  const at = await home({
    dispatch: (async (name, args) => {
      if (name !== channel) throw new Error("Unexpected request");
      const request = invokeContract[channel].request.parse(args);
      return handlers[channel](...request);
    }) as CoreDispatch,
  });
  const view = await connectClient(await at.join(), {});
  const drawn = service.view().integrations.find((row) => row.id === "mcp-notes")?.actionsRevision;
  listed.push(spec("pin_note", "changes"));
  await expect(view.invoke(channel, ["mcp-notes", "allow", undefined, drawn])).rejects.toThrow();
  expect(store.approvals()).toEqual({});
  await view.close();
});
